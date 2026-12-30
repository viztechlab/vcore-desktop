## Summary

- What does this PR change and why?

## Verification

- [ ] `python scripts/check-encoding.py` passes (0 problems)
- [ ] Rust check/tests pass (`scripts\cargo-env.ps1 check` / `test`)
- [ ] UI typecheck and build pass (`cd ui && npx tsc --noEmit && npm run build`)
- [ ] All user-facing copy, comments, and docs are in English (ASCII `-`, no em/en dashes)
- [ ] Any modal/popover backdrop dismissal uses `useBackdropDismiss`
- [ ] No secrets, `.db*`, or `.vcore/` temp files included
