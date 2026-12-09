# Security Policy

## Reporting a vulnerability

Please report security issues **privately**. Do not open a public issue, discussion or pull request for a suspected vulnerability.

- Preferred channel: GitHub private vulnerability reporting on this repository (**Security → Report a vulnerability**). Reports there are visible only to the maintainers.
- Include: affected component (`constitution`, `bench`, MCP server, hosted service, extension), version or commit, steps to reproduce, and impact.
- Please do not include real conversation content or personal data in a report. A minimal reproduction is enough.

What to expect:

- Acknowledgement within 7 days.
- An initial assessment (accepted / needs more information / not a vulnerability) within 14 days.
- Fixes for accepted issues are released as soon as practical. Reporters are credited in the advisory unless they ask not to be.

This is a volunteer-run project with no bug bounty.

## Supported versions

Candor is pre-release (`0.x`). Only the latest commit on the default branch and the latest published `0.x` release receive security fixes. Older `0.x` releases are not patched; upgrade to the latest release.

| Version | Supported |
|---|---|
| latest `0.x` release | yes |
| default branch (`main`) | yes |
| older releases | no |

## Scope

In scope: code in this repository (constitution compiler, benchmark harness, MCP server, hosted service, adapters, browser extension).

Out of scope: vulnerabilities in the AI platforms Candor runs on (report those to the platform vendor), and in third-party data APIs.
