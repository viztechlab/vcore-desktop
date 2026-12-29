use std::collections::VecDeque;

/// Matches VCORE's 256 KB freshness ceiling for 30fps live JPEG screencasts.
pub const MAX_BROWSER_BUFFERED_BYTES: usize = 256 * 1024;
/// Matches VCORE's 4 MB ceiling for PTY byte streams.
pub const MAX_TERMINAL_BUFFERED_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug)]
pub struct FramePacer {
    max_bytes: usize,
    buffered_bytes: usize,
    queue: VecDeque<Vec<u8>>,
    dropped_frames: u64,
}

impl FramePacer {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            buffered_bytes: 0,
            queue: VecDeque::new(),
            dropped_frames: 0,
        }
    }

    pub fn push_frame(&mut self, frame: Vec<u8>) -> bool {
        if frame.len() > self.max_bytes {
            self.dropped_frames += 1;
            return false;
        }
        // Drop oldest stale frames until this fresh frame fits within budget.
        while self.buffered_bytes + frame.len() > self.max_bytes {
            if let Some(old) = self.queue.pop_front() {
                self.buffered_bytes = self.buffered_bytes.saturating_sub(old.len());
                self.dropped_frames += 1;
            } else {
                break;
            }
        }
        self.buffered_bytes += frame.len();
        self.queue.push_back(frame);
        true
    }

    pub fn pop_frame(&mut self) -> Option<Vec<u8>> {
        let frame = self.queue.pop_front()?;
        self.buffered_bytes = self.buffered_bytes.saturating_sub(frame.len());
        Some(frame)
    }

    pub fn buffered_bytes(&self) -> usize {
        self.buffered_bytes
    }

    pub fn dropped_frames(&self) -> u64 {
        self.dropped_frames
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_pacer_drops_stale_frames_over_256kb_budget() {
        let mut pacer = FramePacer::new(MAX_BROWSER_BUFFERED_BYTES);
        let frame_a = vec![1u8; 140 * 1024];
        let frame_b = vec![2u8; 140 * 1024];
        assert!(pacer.push_frame(frame_a));
        assert!(pacer.push_frame(frame_b));
        assert_eq!(pacer.dropped_frames(), 1);
        assert!(pacer.buffered_bytes() <= MAX_BROWSER_BUFFERED_BYTES);
        let popped = pacer.pop_frame().unwrap();
        assert_eq!(popped[0], 2u8);
    }
}
