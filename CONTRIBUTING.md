# Contributing

Thank you for looking. This project is young and has been built by a very small group, so reports from real use are especially valuable.

## Reporting a problem

Open an issue with: what you did, what you expected, what happened, and your system and version. For problems starting the program, attach the last lines of `%LOCALAPPDATA%\AssetManagement\logs\standalone.log` (on Linux, what the terminal printed) after removing anything private.

Security problems: see [docs/SECURITY.md](docs/SECURITY.md).

## Changing the code

1. Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. Keep a change to one thing. Include a test that fails without it; for a rule that refuses something, test the refusal.
3. Run `npm run typecheck`, `npm run check:forms` and `npm run test:changed`. Say in the pull request what you ran and what you did not.
4. Do not edit released migrations. Do not add a dependency without saying why.
5. Never commit real data: no databases, exports, workbooks, screenshots with names, `.env` files or certificates.

## Licence

By contributing you agree that your contribution is licensed under the MIT licence of this project.
