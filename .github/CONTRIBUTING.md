# Contributing to AndrewWangDev Portal

Thank you for your interest in contributing! Whether you are reporting a bug, proposing a new feature, or submitting code improvements, we welcome and appreciate your support.

---

## Code of Conduct

All contributors and participants are expected to adhere to our [Code of Conduct](CODE_OF_CONDUCT.md). Please ensure interactions remain respectful, inclusive, and professional.

---

## Getting Started

### Local setup

Follow the [local quickstart](../README.md#run-locally) in a fresh clone of your fork. It installs the locked dependencies, configures Wrangler, and initializes D1 with its migration history. Use the [upgrade guide](../docs/d1.md#upgrade-an-existing-database) for an existing database.

---

## Development & Testing Workflow

### Verification before submission

Run the [CI checks](../README.md#test-and-release) with the example Wrangler configuration before opening a pull request. GitHub requires **Build & Static Type Check** on an up-to-date branch targeting `main`.

### Git Commit Guidelines
We follow the [Conventional Commits](https://www.conventionalcommits.org/) specification:
* `feat:` A new feature or user-facing enhancement
* `fix:` A bug fix
* `security:` A security vulnerability fix or authentication hardening
* `docs:` Documentation changes only
* `refactor:` Code refactoring without changing observable behavior
* `perf:` A code change that improves performance
* `chore:` Build scripts, dependency updates, or internal tooling changes

Example:
```bash
git commit -m "fix(auth): enforce strict session token version verification in middleware"
```

---

## Submitting a Pull Request

1. Create a new topic branch from `main`:
   ```bash
   git checkout -b fix/your-issue-or-feature
   ```
2. Make clean, focused commits with meaningful commit messages.
3. Run the local CI checks listed above.
4. Push your branch to your fork:
   ```bash
   git push origin fix/your-issue-or-feature
   ```
5. Open a Pull Request against `main`. Fill out all relevant sections in the PR template.

---

## Questions and Support

* For general questions and architecture discussions, join [GitHub Discussions](https://github.com/AndrewWangDev/My_Personal_Blog/discussions).
* For reproducible bugs or feature ideas, please open an issue using the appropriate [Issue Template](https://github.com/AndrewWangDev/My_Personal_Blog/issues/new/choose).
* For private security reports, please refer to [SECURITY.md](SECURITY.md).
