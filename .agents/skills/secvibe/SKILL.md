---
name: secvibe
description: Security for AI-generated code. Use when the person builds with AI coding assistants (Cursor, Copilot, Claude Code) and needs security review, vulnerability detection, or secure coding guidance. Guidance only: Sable cannot scan or fix code.
---

# SecVibe: security for AI-generated code

Upstream: https://secvibe.gcsa.com (Proprietary). SecVibe Code co-developed by GCSA and HKU.

## What makes it unique
- Security controls purpose-built for AI-generated code patterns traditional SAST/DAST miss
- Real-time analysis during AI coding (not post-hoc scanning)
- Context-aware adaptive controls based on app exposure, user types, environment
- VS Code extension + cloud platform
- Complements existing SAST/SCA/DAST workflows
- Enterprise DLP, offense-defense agents, zero-trust policies, low token use, zero telemetry

## Free vs paid
- VS Code extension available; cloud platform has free early access
- Enterprise features (DLP, zero-trust) for teams

## What the person must supply
- SecVibe VS Code extension or cloud account, or their own SAST/SCA/DAST tools
- Sable cannot scan, fix or deploy code
