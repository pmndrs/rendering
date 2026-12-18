# Getting sponza.dev online

The code deploys from git through GitHub Pages. The lit building (24 MB of baked model, textures and lightmaps) is too big and too changeable for git, so it lives in a Cloudflare R2 bucket and the site reads it from there.

```
git (main)  ->  pmndrs/sponza.dev's workflow  ->  its GitHub Pages   sponza.dev      the walk
git (main)  ->  this repo's workflow          ->  its GitHub Pages   pmndrs.github.io/rendering/sponza/ and /library/
this laptop ->  upload script   ->  Cloudflare R2  assets.sponza.dev/lit/v1/   the lit building
```

Everything on the code side is already in the branch. The steps below are the parts that need your accounts. Run commands from the repo root.

## Where it stands (19 December 2026)

Part 1 is done, on the bucket's `r2.dev` address for now:

- Bucket `sponza` in the Poimandres account, public address on, CORS applied, `v1` uploaded.
- The building is at `https://pub-9cef25fd2b484444a84f4b1a76befcaf.r2.dev/lit/v1`. Use that as `LIT_URL` until the custom domain exists.
- Still to do in Part 1: the custom domain `assets.sponza.dev`, once sponza.dev's DNS has moved to Cloudflare. Then change `LIT_URL` on pmndrs/sponza.dev to it and run the deploy in step 9. No re-upload is needed; both addresses serve the same bucket.

In Part 3, the repository and a first deploy are done: the walk is live at https://pmndrs.github.io/sponza.dev/. The DNS and the custom domain (steps 10 to 12) are still to do.

## Part 1: the bucket (about 15 minutes)

1. **Turn on R2.** Go to [dash.cloudflare.com](https://dash.cloudflare.com), pick the account, then **R2 Object Storage** in the sidebar. The first time, it asks for a payment card. The free tier is 10 GB stored, and downloads are never charged, so this should cost nothing.

2. **Log wrangler in.** This opens a browser to approve:

   ```powershell
   npx wrangler@4 login
   ```

3. **Make the bucket.** The name `sponza` is used in the rest of this page; change it everywhere if you pick another.

   ```powershell
   npx wrangler@4 r2 bucket create sponza
   ```

4. **Give it a public address.** Pick one:

   - **Quick, for a first test:** turn on the bucket's `r2.dev` address. Cloudflare rate-limits it, so it is not for launch.

     ```powershell
     npx wrangler@4 r2 bucket dev-url enable sponza
     ```

     It prints an address like `https://pub-xxxxxxxx.r2.dev`.

   - **For launch:** a custom domain, `assets.sponza.dev`. This only works if sponza.dev's DNS is on Cloudflare (the domain is added to the account as a site and the registrar's nameservers point at Cloudflare). Then in the dashboard: **R2 Object Storage → sponza → Settings → Custom Domains → Add**, and enter `assets.sponza.dev`. Cloudflare makes the DNS record itself.

5. **Allow the site to read it.** The allowed sites are listed in `atrium/tools/cors.json` (sponza.dev, pmndrs.github.io and the local dev server). Edit that file first if the site will live somewhere else.

   ```powershell
   npx wrangler@4 r2 bucket cors set sponza --file atrium/tools/cors.json
   ```

6. **Upload the building.** This sends the 81 files in `atrium/public/lit` to `lit/v1/` in the bucket. It takes a few minutes.

   ```powershell
   node atrium/tools/upload.mjs sponza v1
   ```

   Add `--dry` to see the commands without sending anything. If `atrium/public/lit` is missing on the machine, run `pnpm --filter @pmndrs/sponza-atrium building` first; that needs the bake in `sponza/dist/light`.

7. **Check it.** Open this in a browser, with your bucket's address. It should show a small JSON file:

   ```
   https://assets.sponza.dev/lit/v1/light.json
   ```

   The walk's address for the building, used below as `LIT_URL`, is everything up to and including `/lit/v1`.

## Part 2: try it locally against the bucket (optional, 2 minutes)

This proves the bucket and CORS work before anything is public. Stop the dev server if it is running, then:

```powershell
$env:VITE_LIT_URL = 'https://assets.sponza.dev/lit/v1'; pnpm --filter @pmndrs/sponza-atrium dev
```

Open http://localhost:5370. The Network tab should show `sponza-lit.gltf` coming from the bucket. If the door never opens and the console says "blocked by CORS policy", step 5 did not take, or the address in `cors.json` is wrong.

## Part 3: the site

The walk is served from its own repository, [pmndrs/sponza.dev](https://github.com/pmndrs/sponza.dev), so it can sit at the root of sponza.dev while pmndrs/rendering keeps its own Pages site (the demo and the library). There is no source in that repository: its **Deploy** workflow checks out pmndrs/rendering, builds `atrium/`, and publishes it. Nothing is shared between the two repositories, so there are no keys or tokens.

8. **Done: the repository, its Pages (source: GitHub Actions) and its `LIT_URL` variable.** The variable is under **pmndrs/sponza.dev → Settings → Secrets and variables → Actions → Variables**.

9. **Deploy.** Run by hand after a change to the walk lands on `main` of pmndrs/rendering:

   ```powershell
   gh workflow run deploy.yml -R pmndrs/sponza.dev
   ```

   Add `-f ref=<branch>` to build a branch instead. Until the custom domain is set, the walk is at https://pmndrs.github.io/sponza.dev/.

10. **Point sponza.dev at GitHub.** At whoever runs sponza.dev's DNS, add these for the bare domain:

    | Type | Name | Value |
    | --- | --- | --- |
    | A | `@` | `185.199.108.153` |
    | A | `@` | `185.199.109.153` |
    | A | `@` | `185.199.110.153` |
    | A | `@` | `185.199.111.153` |
    | CNAME | `www` | `pmndrs.github.io` |

    If the DNS is on Cloudflare, set these to **DNS only** (grey cloud), at least until GitHub has issued its certificate. `shadow.sponza.dev` is a separate record and is not touched by any of this.

11. **Set the domain on the repo.** **pmndrs/sponza.dev → Settings → Pages → Custom domain**, enter `sponza.dev`, save, and wait for the DNS check to pass. Then tick **Enforce HTTPS**. `.dev` domains only work over HTTPS, so the site will not load until the certificate is issued; that can take up to an hour.

12. **Open https://sponza.dev** on the laptop, then on a phone.

## Things to know

- **pmndrs/rendering's own Pages site is unchanged in shape:** the demo at `/rendering/sponza/`, the library at `/rendering/library/` once this branch is merged, and the front page still sends people to the demo. Its workflow builds the walk on pull requests as a check but does not publish it.
- **Deploys are by hand.** A push to pmndrs/rendering does not redeploy sponza.dev. Making it automatic needs a token that lets one repository start a workflow in the other.
- **Verifying the domain** for the pmndrs organisation (**Organisation settings → Pages → Add a domain**) stops anyone else claiming sponza.dev on GitHub. Worth doing, not required.

## After a new bake

Never overwrite a version: the files are cached for a year.

```powershell
pnpm --filter @pmndrs/sponza-atrium building
```

```powershell
node atrium/tools/upload.mjs sponza v2
```

Then change the `LIT_URL` variable on pmndrs/sponza.dev to end in `/lit/v2` and run the deploy in step 9. Old versions can be deleted from the bucket once the new site is live.

## What was checked, and what was not

- Checked: the upload, the CORS rules and the public address on the real bucket; the walk loading the whole building from the bucket, both from the local dev server and from https://pmndrs.github.io/sponza.dev/; the Deploy workflow in pmndrs/sponza.dev running green on this branch.
- Not checked: the changed workflow in pmndrs/rendering (it runs when the branch is merged), the custom domains, any phone, and load time on a normal connection (the test machine was on a slow one).
