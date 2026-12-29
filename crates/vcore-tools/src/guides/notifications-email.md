# Notifications & Email (SMTP)

UI path: **Settings → Notifications**.

## Desktop notifications

Per-device preferences stored in app prefs (`desktop_prefs` key `notifications`, mirrored to localStorage `vcore.notifications.v1`):

- `enabled` - master switch for desktop notifications.
- `teams` - new Team messages.
- `mentions` - mentions and task assignments.
- `agents` - assistant finished.
- `questions` - questions and permission requests.
- `errors` - assistant errors.
- `focused` - also notify while the app window is focused (default off).
- `preview` - include message text previews (default off; body is hidden otherwise).

Use `vcore_settings` area `notifications`: `get` returns these values; `update` accepts any subset of the booleans. Changes are saved and pushed to the open app window live.

## Email notifications (SMTP)

Configured under Notifications → Email notifications and stored in `desktop_smtp` (password encrypted, write-only):

- `enabled` (bool), `host`, `port` (465 for `tls`, 587 for `starttls`), `tls` (`tls` or `starttls`), `user`, `password` (write-only; leave empty to keep saved password), `from`, `to`.

Rules:
- Enabling requires valid `from` and `to` addresses and `host`.
- If `user` is set, a saved password is required (`saved:true`).
- **Save and send test** sends a test email; the Desktop notification helper sends email only for categories that are also enabled for desktop? Email is sent when `vcore.mail` is on and the notification fires via `/api/notifications/send`.
- Email works even when desktop alerts are off (the SMTP `enabled` switch is separate from the desktop `enabled` switch).

Use `vcore_settings` area `mail`: `get` (returns config with `saved:true/false`, never the password), `update` (partial merge accepted; pass `password` only when changing it), `test` (sends a test email using current settings).

Never echo a password/API key in chat. If a test fails, suggest checking host/port/TLS combination (465=`tls`, 587=`starttls`), app-specific password, and sender address verification.
