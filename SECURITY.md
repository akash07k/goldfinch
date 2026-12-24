# Security

## Report a vulnerability

Please do not open a public issue for a security problem. Use
[private vulnerability reporting](https://github.com/akash07k/goldfinch/security/advisories/new)
instead.

Include the Goldfinch version, the steps to reproduce the problem and what
someone could do with it. Remove API keys, personal paths and private content.

## Supported versions

Security fixes go into the latest release.

## Known limits

Tools and extensions run with the permissions of the user running the backend.
The standalone backend and optional local network access do not authenticate
users. See [Remote access](README.md#remote-access) before enabling them.
