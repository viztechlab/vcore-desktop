use serde_json::{json, Value};
use std::collections::BTreeMap;
use vcore_llm::UsageStats;

pub fn valid_rates(rates: &Value) -> bool {
    rates.as_object().is_some_and(|m| {
        m.len() <= 128
            && m.iter().all(|(id, v)| {
                id.len() <= 256
                    && v["model"].as_str().is_some_and(|s| s.len() <= 512)
                    && ["input", "output", "cacheRead", "cacheWrite"]
                        .iter()
                        .all(|k| {
                            (k.starts_with("cache") && v[*k].is_null())
                                || v[*k]
                                    .as_f64()
                                    .is_some_and(|r| (0.0..=1_000_000.0).contains(&r))
                        })
            })
    })
}

pub fn estimate(rates: &Value, id: &str, model: &str, u: &UsageStats) -> Option<f64> {
    let rate = &rates[id];
    if rate["model"].as_str() != Some(model) {
        return None;
    }
    let input = rate["input"].as_f64()?;
    let read = u.cached_read_tokens.min(u.input_tokens);
    let write = u.cached_write_tokens.min(u.input_tokens - read);
    Some(
        ((u.input_tokens - read - write) as f64 * input
            + read as f64 * rate["cacheRead"].as_f64().unwrap_or(input)
            + write as f64 * rate["cacheWrite"].as_f64().unwrap_or(input)
            + u.output_tokens as f64 * rate["output"].as_f64()?)
            / 1_000_000.0,
    )
}

#[derive(Default)]
struct Line {
    input: u64,
    output: u64,
    cached: u64,
    writes: u64,
    missing: u64,
    usd: f64,
    unpriced: bool,
}
#[derive(Default)]
pub(crate) struct Meter(BTreeMap<(String, String), Line>);
impl Meter {
    pub fn record(&mut self, rates: &Value, id: &str, model: &str, usage: Option<&UsageStats>) {
        let line = self.0.entry((id.into(), model.into())).or_default();
        let Some(u) = usage else {
            line.missing += 1;
            return;
        };
        line.input += u.input_tokens;
        line.output += u.output_tokens;
        line.cached += u.cached_read_tokens;
        line.writes += u.cached_write_tokens;
        if let Some(cost) = estimate(rates, id, model, u) {
            line.usd += cost;
        } else {
            line.unpriced = true;
        }
    }
    pub fn snapshot(&self) -> Value {
        let mut total = 0.0;
        let mut complete = !self.0.is_empty();
        let lines: Vec<_> = self
            .0
            .iter()
            .map(|((id, model), l)| {
                let known = !l.unpriced && l.missing == 0;
                complete &= known;
                total += l.usd;
                json!({"id":id,"model":model,"input":l.input,"output":l.output,"cacheRead":l.cached,
                "cacheWrite":l.writes,"missing":l.missing,"usd":known.then_some(l.usd)})
            })
            .collect();
        json!({"usd":complete.then_some(total),"lines":lines})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cached_input_is_not_double_billed_and_missing_is_not_free() {
        let rates = json!({"a":{"model":"test","input":2,"output":5,"cacheRead":1,"cacheWrite":3}});
        assert!(valid_rates(&rates));
        let usage = UsageStats {
            input_tokens: 100,
            output_tokens: 4,
            cached_read_tokens: 50,
            cached_write_tokens: 10,
            ..Default::default()
        };
        assert_eq!(estimate(&rates, "a", "test", &usage), Some(0.00018));
        assert_eq!(estimate(&rates, "a", "changed", &usage), None);
        let mut m = Meter::default();
        m.record(&rates, "a", "test", Some(&usage));
        m.record(&rates, "a", "test", Some(&usage));
        assert_eq!(m.snapshot()["usd"], 0.00036);
        m.record(&rates, "b", "other", None);
        assert!(m.snapshot()["usd"].is_null());
    }
}
