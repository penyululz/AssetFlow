# Contributing

Thank you for looking. This project is young and has been built by a very small group, so reports from real use are especially valuable.

## Reporting a problem

Open an issue with: what you did, what you expected, what happened, your Windows version, and whether the computer is the host or a client. For installation problems, attach the relevant log from `C:\ProgramData\AssetManagement\logs` after removing anything private.

Security problems: see [docs/SECURITY.md](docs/SECURITY.md).

## Changing the code

1. Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. Keep a change to one thing. Include a test that fails without it; for a rule that refuses something, test the refusal.
3. Run `npx tsc --noEmit`, `npx tsx scripts/check-forms.ts` and the tests that cover what you touched. Say in the pull request what you ran and what you did not.
4. Do not edit released migrations. Do not add a dependency without saying why.
5. Never commit real data: no databases, exports, workbooks, screenshots with names, `.env` files or certificates.

## Licence

By contributing you agree that your contribution is licensed under the MIT licence of this project.
