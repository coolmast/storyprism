# Contributing

Thanks for wanting to help! Bug reports and pull requests are welcome.

## Before a bigger change

Open an issue first, so we can agree on the direction before you spend time on
it. Small fixes can go straight to a pull request.

## Pull requests

Development rules (workflow, checks, what must not change, data safety, UI
conventions) are in [AGENTS.md](AGENTS.md); they apply to people and AI
agents alike.

- One topic per pull request, with a short description of what and why.
- Run `npm run lint --workspace web`, `npm run build --workspace web` and
  `npm run book-test --workspace server` before you push. The last one plans
  fixed photobooks in every layout style and fails if one changed; after an
  *intended* layout change run it with `-- --update` and commit the new
  snapshot.
- Do not commit personal data: stories, photos, `.env` files, tokens, or any
  files from the Saal/CEWE software (fonts, templates, projects).

## License of your contribution

Storyprism is licensed under the
[AGPL-3.0-or-later](LICENSE). By opening a pull request you confirm that:

1. **You wrote the contribution, or have the right to submit it** under this
   project's license (this is the
   [Developer Certificate of Origin 1.1](https://developercertificate.org/)).
   Add a `Signed-off-by: Your Name <you@example.com>` line to your commits
   (`git commit -s`) to say so.
2. **You license it under AGPL-3.0-or-later**, like the rest of the project.
3. **You also allow the maintainer to license your contribution under other
   terms**, for example in a commercial edition of Storyprism, in addition to
   the AGPL. You keep the copyright to your contribution.

If you cannot agree to point 3, please say so in the pull request; the
maintainer can then decide whether the contribution can be accepted without it.
