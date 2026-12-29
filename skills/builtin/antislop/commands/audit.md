---
description: Audit existing UI, copy, or code comments against antislop rules (Mode 2)
argument-hint: "[page, component, or path]"
aliases: [review, check]
---

Run a Mode 2 **antislop audit** on $ARGUMENTS.

Read `.skills/antislop/SKILL.md` first (and load `.skills/antislop-ui/SKILL.md`, `.skills/antislop-copywriting/SKILL.md`, `.skills/antislop-human/SKILL.md`, `.skills/antislop-layoutmobile/SKILL.md`, or `.skills/antislop-code/SKILL.md` as relevant).

Output a numbered finding report sorted by priority:
1. Rule ID (`R-XX`) and file/location
2. Why it reads as generic AI slop or lacks purpose
3. Concrete fix that keeps the existing design system intact

Do not edit files unless the user asks you to apply the fixes.
