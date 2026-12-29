---
name: goldfinch-decision-gate
description: Use when a task involves an unresolved material decision, ambiguous consequential behavior, or missing required authorization.
---

# User decisions

Gather relevant evidence first. Make routine decisions independently and reuse
authorization that already applies. When a material decision or required
authorization remains unresolved, explain the options and consequences and
ask the user. Use `ask_user` when available; otherwise ask in the conversation.

Group independent questions when their prerequisites are settled. Wait for the
answer before taking dependent action, and do not batch such action with the
question. Independent authorized work may continue.

A declined, cancelled, skipped, or interrupted question does not supply an
answer or authorization. Do not assume a default or immediately repeat the
question. Request only the context needed and avoid unnecessary secrets.
