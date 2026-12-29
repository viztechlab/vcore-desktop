# Profile & Users

## Profile (Settings → Profile)

Editable fields on the local user: `displayName`, `nickname`, `email`, `phone`, `bio`, `presenceMessage`, `sceneAvatarId` (pixel scene avatar from Studio/Avatars), and `avatarUrl` (profile picture as `data:image/...;base64,...`, max ~500 KB, empty string clears).

Use `vcore_settings`:
- area `profile` — `get` (current/primary user; optional `id`), `update` / `set` with any of the fields above.
- area `users` — `list`, `get` (with `id`), `create` (`username`, `displayName`, `password` >= 4 chars, `isAdmin`), `update` (same profile fields).

## Users & Access (Settings → Users & Access)

- Multi-user accounts are used in HOST mode (Team channels, invitations) and JOIN mode login.
- The primary local-first user is the first admin created automatically. Additional users can be added with username, display name, password and admin flag.
- Passwords are hashed and never returned; `vcore_settings` cannot read or change a password.
- Share grants and invitations are managed from Studio / Team settings, not from `vcore_settings`.

## Avatars

**Settings → Avatars** (Avatar Studio) creates pixel-art scene avatars (palette, hair, outfit, accessories, animation preview). Select one as `sceneAvatarId` in the profile; profile pictures are separate image data URLs. Use the UI to draw avatars; `vcore_settings` can assign an existing scene avatar id to a user.
