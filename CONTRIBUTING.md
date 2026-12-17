# Contributing to Pandesh

Thanks for helping make a **local-first Windows AI personal assistant** more useful, accessible, and reliable.

**Start here:** [First contributions](docs/CONTRIBUTOR_START_HERE.md) · [Discussions](https://github.com/siddharthakki/Pandesh/discussions) · [Support](SUPPORT.md) · [Roadmap](docs/ROADMAP.md) · [Code of Conduct](CODE_OF_CONDUCT.md).

**Source:** the Core and desktop app are in this repository; see *Run from source* in the [README](README.md#quick-start). You can help with code, documentation, real-world testing, accessibility reviews, local-model compatibility reports and reproducible bug reports.

## Where to contribute right now

- **Questions, ideas and model experiences:** use [GitHub Discussions](https://github.com/siddharthakki/Pandesh/discussions).
- **Show what Pandesh did on your PC:** [share a run](https://github.com/siddharthakki/Pandesh/discussions/new?category=show-and-tell); runs can be featured on the [community page](https://siddharthakki.github.io/Pandesh/community/).
- **Installer, model connectivity, UI, task failures, docs and accessibility:** use [Pandesh issues](https://github.com/siddharthakki/Pandesh/issues/new/choose).
- **Security vulnerabilities:** follow [SECURITY.md](SECURITY.md) via private vulnerability reporting, never public issues.

## Contributor workflow

We follow a strict, auditable, and security-conscious contribution lifecycle:

```text
Fork repository
  -> Create feature/fix branch
  -> Implement & self-test
  -> Open Pull Request (fill out PR template)
  -> Automated security scanning & isolated checks
  -> Maintainer security & code review
  -> Merged to main by Maintainer
```

Contributors do not receive direct write access to `main`. All changes enter through pull requests.

## Send your first PR

1. Check [good first issues](https://github.com/siddharthakki/Pandesh/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) (e.g. documentation, model compatibility tables, accessibility audits).
2. Fork `siddharthakki/Pandesh` to your personal GitHub account.
3. Create a branch with a descriptive name (`docs/improve-setup-guide`).
4. Make your changes and verify accuracy of markdown, links, and formatting.
5. Open a Pull Request targeting `main`. Complete the PR template checklists.
6. The maintainer will review the diff on GitHub. Re-reviews are triggered on new pushes.

## P0: Security & untrusted code execution boundary

- **We never execute untrusted contributor code on our development Windows PC.**
- No pull request will be pulled down to a maintainer machine or run under a personal environment without thorough diff review.
- Any future execution of tests or builds will occur only on disposable, isolated GitHub-hosted runners with least-privilege tokens, zero secrets, and zero access to personal files, Ollama servers, local disks, or private network services.
- Never add hidden install scripts, network payloads, unverified binary blobs, or unauthorized telemetry.

## Build and test

- Build and run: follow *Run from source* in the [README](README.md#quick-start) (Node.js 24, `npm ci`, `node esbuild.core.js`, a separate data folder).
- Tests: `npm test` runs the whole suite; it takes a while, so run the test files next to your change first. Type checks: `npm run compile`.
- Some tests talk to a local Ollama. Point `KARKEDIKHA_OLLAMA_URL` at an address with nothing listening if you do not want them to load a model.
- PR checks run on GitHub-hosted runners with read-only default tokens; maintainer approval is required before workflows run on forks.
- Protect least-privilege approvals, process-ownership safety, and durable task outcomes.

## Copyright and licensing

Pandesh is licensed under the [MIT License](LICENSE). By submitting a pull request, you confirm that your contribution is your original work (or you have the legal right to submit it) and agree that it will be licensed under the MIT License. Third-party components, fonts, icons, and AI models retain their respective upstream licenses.

## Privacy and conduct

Follow our [Code of Conduct](CODE_OF_CONDUCT.md). Never submit credentials, private personal data, confidential files, or unredacted database contents.
