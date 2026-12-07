## Summary
Describe what this PR changes and why.

## Type of Change
- [ ] Platform adapter fix / DOM drift update
- [ ] New platform adapter
- [ ] Archive / export format / storage improvement
- [ ] Security / privacy hardening
- [ ] UI / accessibility improvement
- [ ] Documentation / tests

## Verification Checklist
- [ ] `pnpm typecheck` passes cleanly
- [ ] `pnpm test` passes all unit, integration, security, and stress tests
- [ ] `pnpm build` succeeds and `dist/chrome-mv3/manifest.json` has **zero** static `host_permissions`
- [ ] `pnpm test:e2e` passes in real Chromium MV3
- [ ] No real user chat exports, credentials, tokens, or local paths are included
- [ ] No CAPTCHA/auth/rate-limit bypass or silent audio recording was introduced
