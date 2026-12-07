# Publishing the developer kits (7 Dec 2026)

Simon approved building and going public with the starter kits and the price guard kit on 7 Dec 2026. Nothing here has been published: building is done, publishing is a separate step for the lead, after Simon has made the npm account (part A).

What there is, all in the repo (https://github.com/Screed369/proofprice):

- `packages/price-guard`: the npm package `@proofprice/price-guard` 0.1.0 (MIT, zero dependencies).
- `examples/vercel-ai-sdk`, `examples/openai-agents`, `examples/langchain`, `examples/llamaindex`, `examples/claude-agent-sdk`: runnable starters. These are not published to npm or PyPI: people copy the folder or clone the repo. The lead only needs to link them.
- The page https://proofprice.com/developers links all of it (it appears after the next production deploy of `main`).

## A. Simon: make the npm account and the `proofprice` organisation (about 10 minutes, once)

Use the ProofPrice address, hello@proofprice.com, never an Autoza address.

1. Go to https://www.npmjs.com/signup.
2. Username: `proofprice` if free (otherwise `proofprice-hq`). Email: `hello@proofprice.com`. Choose a password and keep it in your password manager.
3. npm sends a code to hello@proofprice.com. Open it in the ProofPrice Gmail and paste it in to verify the email.
4. Turn on two-factor authentication: profile picture (top right) > Account > Two-Factor Authentication > Enable 2FA > "Authorization and Publishing" > use an authenticator app on your phone and save the recovery codes. npm will not let you publish without it.
5. Make the organisation (this is what gives the `@proofprice/` name): https://www.npmjs.com/org/create > Organization name `proofprice` > choose the **Unlimited public packages** plan, which is free > Create. If `proofprice` is taken, tell the lead before choosing another name, because the package name in `package.json` must match.
6. Tell the lead "npm done". Nothing else is needed from you until the publish, when npm may ask for one 6-digit code from your authenticator app. Send it to the lead when asked; it works for about 30 seconds.

Do not paste the password or a token into chat or any file in the repo.

## B. Lead: publish `@proofprice/price-guard`

Only after Simon says the account is done. No spending, no sign-ups beyond that.

```bash
git checkout main && git pull --ff-only
npm ci
npm test                                 # includes the price-guard tests
npm run typecheck                        # includes the price-guard package
cd packages/price-guard
npm run build                            # tsc -> dist/
npm pack --dry-run                       # should list only: LICENSE, README.md, package.json, dist/*
npm login                                # opens a browser; log in as the proofprice account (Simon types the 2FA code)
npm whoami                               # expect: proofprice
npm publish --access public              # may ask Simon for one 6-digit code
npm view @proofprice/price-guard version # expect 0.1.0
```

After the publish:

1. In a scratch folder: `npm i @proofprice/price-guard` and run the README quickstart once against the live site (`checkPrice`, `shouldPay`, `verifyProof`). It must print `pay` for a Bristol price of 350000 GBP per home and `valid: true` with `answerMatches: true`.
2. Add the install line to the Notion Run Log. Record the date, version and who published.
3. If something is wrong, do not unpublish. npm only allows that within 72 hours and it breaks anyone who installed. Fix it and publish 0.1.1 (`npm version patch` inside the package folder, then rebuild and publish).
4. Later versions: bump `version` in `packages/price-guard/package.json`, update the README if the API changed, run the tests, build, publish.

Provenance (optional, later): publishing from a GitHub Action with `npm publish --provenance` needs an npm automation token stored as a repository secret. That is a secret and a new workflow, so it is a "Simon is needed" decision, not part of this first publish.

## C. Lead: where to list it (one line each, ready to paste)

Open each list's contributing guide first: formats and categories change. Each entry is a pull request or a form on someone else's site, so it needs to be done as the ProofPrice account, from hello@proofprice.com, with the same text each time. The text is true as of 7 Dec 2026; do not add claims beyond it.

Server directories and "awesome MCP" lists (the remote server, no install):

- One line: `ProofPrice - what people actually paid, from official records: home sales, rents, fuel, energy, groceries and more in dozens of countries. Free remote MCP server, no key. Returns a price range with sample size, period, source and licence, and a Signed Price Proof you can verify offline. https://proofprice.com/api/mcp`
- Short version for tight lists: `ProofPrice - "what did people actually pay?" for AI agents. Official records, signed proofs, no key. https://proofprice.com`
- Tool-count note (for clients that struggle with long tool lists): `A five-tool address is at https://proofprice.com/api/mcp/lite.`

Framework example lists and docs (the starter kits):

- Vercel AI SDK: `ProofPrice: check a quoted price against what people actually paid before the agent agrees (remote MCP with @ai-sdk/mcp, no ProofPrice key). https://github.com/Screed369/proofprice/tree/main/examples/vercel-ai-sdk`
- OpenAI Agents SDK: `ProofPrice: a buying agent that checks a quote with a remote MCP server (MCPServerStreamableHttp) before agreeing. https://github.com/Screed369/proofprice/tree/main/examples/openai-agents`
- LangChain: `ProofPrice: price-checking agent with langchain-mcp-adapters and create_agent, prints verdict, spending ceiling and a verifiable proof. https://github.com/Screed369/proofprice/tree/main/examples/langchain`
- LlamaIndex: `ProofPrice: a FunctionAgent that checks a quoted price with llama-index-tools-mcp before agreeing. https://github.com/Screed369/proofprice/tree/main/examples/llamaindex`
- Claude Agent SDK: `ProofPrice: an agent whose only tool is a remote MCP price check; a hook prints verdict, ceiling and proof link. https://github.com/Screed369/proofprice/tree/main/examples/claude-agent-sdk`
- Guard package (npm, after part B): `@proofprice/price-guard: checkPrice(), offline verifyProof() and shouldPay() (pay / ask a human / refuse) for agents that spend money. Zero dependencies, MIT. https://www.npmjs.com/package/@proofprice/price-guard`

## D. Things to know before posting

- **Usage meter.** The examples name themselves `example-proofprice-<framework>` (MCP client name or user agent), not `proofprice-example-<framework>`. Any name that starts with `proofprice-` is treated by `lib/usage.ts` as our own traffic and not counted, which would hide every real developer who runs a starter. A test (`examples/starter-kits.test.ts`) keeps it that way. The guard package's own user agent is `price-guard/0.1.0` for the same reason.
- **Questions in plain sentences** (`question=`) are read by fixed rules in `lib/check.ts`. If a sentence cannot be read, the check says which fields to send; the examples use a Bristol home sale quote.
- **Proof link in the Claude Agent SDK starter.** The signed proof is in the MCP result's `_meta`. The Vercel AI SDK, OpenAI Agents, LangChain and LlamaIndex starters were run against our own MCP server and print it. The Claude Agent SDK starter could not be run without a model key: whether the Claude Code runtime passes `_meta` to hooks depends on its version, and the starter says so when it does not.
- **Evidence, not advice.** Keep the wording of every post to what the kits do. Do not call a price "fair" and do not promise savings.
- Posting, pull requests to other repositories and emails are separate actions that need the usual approval; none of them is done by this document.
