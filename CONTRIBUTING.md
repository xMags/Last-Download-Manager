# Contributing to Last Download Manager

Thanks for your interest in Last Download Manager (LDM). It is maintained by
one person in their spare time, so review time is limited. Please read this
guide before opening an issue or a pull request: contributions that do not
follow it are closed without review.

## Issues first

Every pull request needs an issue that a maintainer has accepted.

- **Bug reports:** include the LDM version (**Help > About Last Download
  Manager**), your Windows version, the browser if the extension is involved,
  the steps to reproduce, what you expected and what happened. Search the
  existing issues first.
- **Feature requests:** describe the problem you want solved, not only the
  solution. Not every request fits LDM, and a request is not a promise.
- **Security problems:** do not open a public issue. Follow the
  [security policy](SECURITY.md) instead.

Never paste cookies, site logins, proxy passwords or a private download link:
many links carry a key to the account they belong to. Replace the private part
with `<redacted>`, and check screenshots of your download list too.

## Pull requests

Open a pull request only for an accepted issue, and link it in the
description. Keep it to that one change.

These are closed without review:

- Pull requests with no accepted issue.
- Typo, wording, formatting or whitespace changes on their own.
- Refactors, renames or "cleanups" nobody asked for.
- Dependency bumps, unless an issue asks for one.
- Changes that add a web view or a web-based interface. LDM is a native Win32
  app.
- Changes that get around DRM or other copy protection.
- Generated code the author has not built, run and understood. If an AI tool
  wrote a substantial part of your change, say so; you stay responsible for
  every line.
- Anything with copyrighted media, private values (real server addresses,
  cookies, passwords, accounts) or code you are not free to license under the
  GPL-3.0.

### Before you submit

1. Follow the existing code style (`.clang-format` for C++).
2. Add or update tests when you change behaviour.
3. Run the checks for what you changed, and say in the pull request which
   ones you ran. The [README](README.md#development) lists what you need to
   install first. From a Developer PowerShell for VS, in the repository root:

   ```powershell
   # App
   cmake --preset windows-release
   cmake --build --preset windows-release
   ctest --preset windows-release

   # Browser extension
   node --test extension/test/*.test.mjs

   # Test servers
   node --test tests/fixture-server/*.test.mjs
   ```

4. Use `example.com` or a `.test` name for made-up addresses in code, tests
   and docs.
5. Describe what changed for the user, and include screenshots for visual
   changes.

### Commit messages

One line, in the [Conventional Commits](https://www.conventionalcommits.org/)
style, under 72 characters, saying what changed:

```text
fix(media): treat site lookup timeouts as network problems
feat(ui): offer to retry a failed video lookup in the media panel
```

## Licence

Last Download Manager is licensed under the
[GNU General Public License v3.0](LICENSE). By submitting a contribution, you
agree that it is licensed under the same terms.
