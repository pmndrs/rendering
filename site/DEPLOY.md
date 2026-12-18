# Getting sponza.dev online

The walk is live on a temporary address. What is left is the domain.

```
pmndrs/rendering (main)  ->  pmndrs/sponza.dev's Deploy workflow  ->  its GitHub Pages   the walk
pmndrs/rendering (main)  ->  this repo's Pages workflow           ->  its GitHub Pages   the demo and the library
this laptop              ->  upload script                        ->  Cloudflare R2      the lit building
```

| What | Today | After the domain is set up |
| --- | --- | --- |
| The walk | https://pmndrs.github.io/sponza.dev/ | https://sponza.dev |
| The lit building | `https://pub-9cef25fd2b484444a84f4b1a76befcaf.r2.dev/lit/v1` | `https://assets.sponza.dev/lit/v1` |
| The demo | https://pmndrs.github.io/rendering/sponza/ | unchanged |
| The library | https://pmndrs.github.io/rendering/library/ (once the branch is merged) | unchanged |
| The shadow game | https://shadow.sponza.dev (Vercel) | unchanged |

## What is already done

- **The bucket.** `sponza` in the Poimandres Cloudflare account: public `r2.dev` address on, CORS applied from `atrium/tools/cors.json`, and the 81 files of the building uploaded under `lit/v1/`.
- **The walk's repository.** [pmndrs/sponza.dev](https://github.com/pmndrs/sponza.dev) holds no source. Its **Deploy** workflow checks out pmndrs/rendering, builds `atrium/`, and publishes it to that repository's Pages. Its `LIT_URL` variable holds the building's address.
- **This repository's Pages** publishes the demo and the library. It builds the walk on pull requests as a check and does not publish it.

## Setting up the domains

### Where sponza.dev is now (looked up 19 December 2026)

- Registered at name.com, and name.com also runs its DNS (`ns1dhq.name.com` and three more).
- One record: `shadow` is a CNAME to Vercel (`002a909d49f32a07.vercel-dns-017.com`).
- Nothing on the bare domain, no `www`, no mail records.

### The recommendation

Move the **DNS** to Cloudflare and leave the **registration** at name.com.

- `assets.sponza.dev` on the bucket only works when Cloudflare runs the domain's DNS. Without it the building stays on the `r2.dev` address, which Cloudflare rate-limits and says is not for production.
- Moving DNS is a nameserver change. It takes minutes, costs nothing, and can be undone by putting name.com's nameservers back. Moving the registration is a separate thing, takes days, and is not needed.
- The Poimandres account already runs `pmnd.rs`, `pmndrs.dev` and `pmndrs.org` this way.

The order below keeps `shadow.sponza.dev` working throughout: its record exists at Cloudflare before the nameservers change.

### Steps

1. **Add the domain to Cloudflare.** [dash.cloudflare.com](https://dash.cloudflare.com) → Poimandres → **Add a domain** → `sponza.dev` → Free plan. Let it scan for existing records.

2. **Check the records before changing anything.** Under **DNS → Records**, make sure these exist, adding any the scan missed. All of them **DNS only** (grey cloud):

   | Type | Name | Value | For |
   | --- | --- | --- | --- |
   | CNAME | `shadow` | `002a909d49f32a07.vercel-dns-017.com` | the shadow game, as it is today |
   | A | `@` | `185.199.108.153` | the walk |
   | A | `@` | `185.199.109.153` | the walk |
   | A | `@` | `185.199.110.153` | the walk |
   | A | `@` | `185.199.111.153` | the walk |
   | CNAME | `www` | `pmndrs.github.io` | `www.sponza.dev` sends people to the walk |

   Grey cloud matters for the GitHub records: GitHub has to see the real records to issue its certificate. `shadow` must be grey too, or Vercel's certificate breaks.

3. **Change the nameservers at name.com.** Cloudflare shows two nameservers for the domain on its overview page. At name.com: **My Domains → sponza.dev → Nameservers**, replace the four name.com ones with Cloudflare's two. If name.com shows DNSSEC as on for the domain, turn it off first. Cloudflare emails when the domain is active, usually within the hour.

4. **Check the shadow game still loads** at https://shadow.sponza.dev.

5. **Verify the domain for the organisation.** **github.com/organizations/pmndrs/settings/pages → Add a domain** → `sponza.dev`. GitHub gives a TXT record; add it in Cloudflare, then press Verify. This stops anyone else on GitHub claiming the domain or a subdomain of it. Not required, but do it now while the DNS page is open.

6. **Set the domain on the walk.** **pmndrs/sponza.dev → Settings → Pages → Custom domain** → `sponza.dev` → Save. Wait for the DNS check to go green, then tick **Enforce HTTPS**. `.dev` domains only load over HTTPS, so the site shows a certificate error until GitHub has issued one. That takes from a few minutes to an hour.

7. **Give the bucket its domain.** Cloudflare → **R2 Object Storage → sponza → Settings → Custom Domains → Add** → `assets.sponza.dev`. Cloudflare makes the DNS record itself (this one is orange, which is right). When it says Active, this should show a small JSON file:

   ```
   https://assets.sponza.dev/lit/v1/light.json
   ```

8. **Point the walk at it and redeploy.**

   ```powershell
   gh variable set LIT_URL -R pmndrs/sponza.dev --body "https://assets.sponza.dev/lit/v1"
   ```

   ```powershell
   gh workflow run deploy.yml -R pmndrs/sponza.dev
   ```

   No re-upload is needed: both addresses serve the same bucket.

9. **Open https://sponza.dev** on the laptop, then on a phone. In the Network tab the building's files should come from `assets.sponza.dev`.

10. **Turn the `r2.dev` address off** once step 9 looks right, so there is one public address for the bucket:

    ```powershell
    cf r2 buckets domains managed replace sponza --no-enabled --force
    ```

### If something goes wrong

- **The door never opens, and the console says "blocked by CORS policy".** The page's address is not in the bucket's allowed list. `atrium/tools/cors.json` already lists `https://sponza.dev`, `https://www.sponza.dev` and `https://pmndrs.github.io`. Add the address, then `cf r2 buckets cors replace sponza --rules '<the array in that file>' --force`.
- **GitHub's DNS check stays red.** The A records are orange in Cloudflare, or the nameserver change has not reached GitHub yet. Remove the custom domain, wait ten minutes, add it again.
- **https://pmndrs.github.io/sponza.dev/ stops working after step 6.** That is expected: GitHub redirects it to the custom domain.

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

- Checked: the upload, the CORS rules and the `r2.dev` address on the real bucket; the walk loading the whole building from the bucket, from the local dev server and from https://pmndrs.github.io/sponza.dev/; the Deploy workflow in pmndrs/sponza.dev running green.
- Not checked: every step under "Setting up the domains" (none has been run), the changed Pages workflow in pmndrs/rendering (it runs when the branch is merged), any phone, and load time on a normal connection (the test machine was on a slow one).
