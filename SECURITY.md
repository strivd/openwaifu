# Security policy

## Report a problem privately

Use **Security → Report a vulnerability** on the [OpenWaifu repository](https://github.com/strivd/openwaifu/security/advisories/new) when available. If the private form is unavailable, ask a maintainer for a private contact channel. A public request for contact should contain no details of the issue.

Include the affected release or commit, platform, expected behavior, observed impact and a minimal reproduction using synthetic data. Say whether the issue affects the launcher, plugin, native transport, phone, relay or website. Include the OpenClaw version when relevant.

Keep real pairing links, QR images, device grants, private keys, account IDs, phone logs, sign-in responses and conversations out of issues and pull requests. Avoid attaching configuration directories, provisioning files, screen recordings or package-manager debug logs.

## If a credential may have escaped

- Revoke or rotate the affected credential with its issuer promptly. For an unauthorized paired phone, revoke its grant on the host. Check access and usage logs.
- Notify maintainers privately with the commit or package version and file path. Omit the value. Pause affected releases and review copies in history, forks, caches, CI logs, build artifacts and registry packages.
- Coordinate any history cleanup with maintainers and collaborators. Deleting the file from the latest commit leaves earlier copies available. Follow [GitHub’s sensitive-data removal guide](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

## Maintainer checks

Reproduce with a disposable profile. Check the latest development branch and affected published versions, document the impact, add a regression test and coordinate the fix and disclosure with the reporter. Follow the [release checklist](OPEN_SOURCE_PLAN.md) before distributing source or packages.
