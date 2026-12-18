# sponza.dev: how it is served

```
pmndrs/rendering (main)  ->  pmndrs/sponza.dev's Deploy workflow  ->  its GitHub Pages   sponza.dev          the walk
pmndrs/rendering (main)  ->  this repo's Pages workflow           ->  its GitHub Pages   pmndrs.github.io/rendering/   the demo and the library
this laptop              ->  upload script                        ->  Cloudflare R2      assets.sponza.dev   the lit building
```

| What | Address |
| --- | --- |
| The walk | https://sponza.dev (`www.sponza.dev` and `pmndrs.github.io/sponza.dev/` redirect to it) |
| The lit building | `https://assets.sponza.dev/lit/v1` |
| The demo | https://pmndrs.github.io/rendering/sponza/ |
| The library | https://pmndrs.github.io/rendering/library/ (once the branch is merged) |
| The shadow game | https://shadow.sponza.dev (Vercel) |

## How it is set up (done 19 December 2026)

- **The domain.** Registered at name.com. Its DNS is run by Cloudflare, in the Poimandres account (nameservers `cheryl.ns.cloudflare.com` and `gerald.ns.cloudflare.com`). To go back, put name.com's nameservers back at name.com.
- **DNS records**, all DNS only (grey cloud) except the bucket's, which Cloudflare made itself:

  | Type | Name | Value | For |
  | --- | --- | --- | --- |
  | A | `@` | `185.199.108.153` to `185.199.111.153` (four records) | the walk, on GitHub Pages |
  | CNAME | `www` | `pmndrs.github.io` | redirects to the walk |
  | CNAME | `shadow` | `002a909d49f32a07.vercel-dns-017.com` | the shadow game |
  | (R2) | `assets` | the `sponza` bucket | the lit building |

  Keep the first three grey. GitHub and Vercel issue their own certificates and need to see the real records.
- **The bucket.** `sponza` in the Poimandres account: custom domain `assets.sponza.dev` (TLS 1.2 and up), CORS from `atrium/tools/cors.json`, the building's 81 files under `lit/v1/`. Its `r2.dev` address (`pub-9cef25fd2b484444a84f4b1a76befcaf.r2.dev`) is still on; nothing uses it now. Turn it off with `cf r2 buckets domains managed replace sponza --no-enabled --force`.
- **The walk's repository.** [pmndrs/sponza.dev](https://github.com/pmndrs/sponza.dev) holds no source. Its **Deploy** workflow checks out pmndrs/rendering, builds `atrium/`, and publishes it to that repository's Pages. Pages has the custom domain `sponza.dev` with HTTPS enforced. The repository variable `LIT_URL` holds the building's address.
- **This repository's Pages** publishes the demo and the library. It builds the walk on pull requests as a check and does not publish it.

## Still worth doing

- **Verify the domain for the organisation.** **github.com/organizations/pmndrs/settings/pages → Add a domain** → `sponza.dev`. GitHub gives a TXT record; add it in Cloudflare's DNS, then press Verify. This stops anyone else on GitHub claiming the domain or a subdomain of it.
- **Open https://sponza.dev on a phone.**

## If something goes wrong

- **The door never opens, and the console says "blocked by CORS policy".** The page's address is not in the bucket's allowed list. Add it to `atrium/tools/cors.json`, then `cf r2 buckets cors replace sponza --rules '<the array in that file>' --force`.
- **A blank page with only "Get the model · Read instead" right after a deploy.** GitHub's CDN keeps the previous front page for up to ten minutes, and it points at a script the new deploy removed. It clears on its own.

## Deploying the walk

Deploys are run by hand, after a change to the walk lands on `main` of pmndrs/rendering:

```powershell
gh workflow run deploy.yml -R pmndrs/sponza.dev
```

Add `-f ref=<branch>` to build a branch instead. A push to pmndrs/rendering does not redeploy on its own; making that automatic needs a token that lets one repository start a workflow in the other.

## After a new bake

Never overwrite a version: the files are cached for a year. Upload under a new one.

```powershell
pnpm --filter @pmndrs/sponza-atrium building
```

```powershell
node atrium/tools/upload.mjs sponza v2
```

The first copies the bake from `sponza/dist/light` into `atrium/public/lit`. The second sends it to `lit/v2/` in the bucket and takes about ten minutes; add `--dry` to see the commands without sending anything. It uses wrangler, which must be signed in (`npx wrangler@4 login`).

Then change `LIT_URL` on pmndrs/sponza.dev to end in `/lit/v2` and deploy. Old versions can be deleted from the bucket once the new site is live.

## Trying a bucket locally

```powershell
$env:VITE_LIT_URL = 'https://assets.sponza.dev/lit/v1'; pnpm --filter @pmndrs/sponza-atrium dev
```

Open http://localhost:5370. Without the variable, the walk reads the local `atrium/public/lit` folder.

## What was checked, and what was not

- Checked: all the DNS records answering from public resolvers; `assets.sponza.dev` serving the building with the CORS and cache headers; https://sponza.dev/index.html loading all 81 files from `assets.sponza.dev` and walking into the court in desktop Chrome; `www`, plain `http` and the old github.io address redirecting to https://sponza.dev; the shadow game still loading.
- Not checked: any phone, load time on a normal connection (the test machine was on a slow one), and the changed Pages workflow publishing from `main` (it has passed as a pull-request check).
