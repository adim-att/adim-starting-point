# Security policy

This file follows the information that the EU Cyber Resilience Act (Regulation (EU) 2024/2847) asks a manufacturer to give. The same text, with the manufacturer details, is on https://asp.adim.cc/security.

## Reporting a vulnerability

Write to **security@adim.cc** with "Security" in the subject (English, Lithuanian or Arabic). Please include what you found, how to reproduce it, and which version of the program or server it affects. Please do not include other people's personal data. The address is also in `https://asp.adim.cc/.well-known/security.txt`.

## Coordinated disclosure policy

- **Acknowledgement** within **5 working days**, then an assessment and regular updates until the problem is fixed.
- **Fixes** for confirmed problems are made without undue delay, free of charge for every customer, and shipped as security updates.
- **Timing:** please wait until a fix is released, or 90 days, whichever is sooner, before you publish details. If a problem is already being used against people, a warning may be published sooner.
- **Safe harbour:** no action is taken against people who report in good faith, who do not access or keep other people's data, and who do not disrupt the service.
- **Credit** if you wish. There are no bounties.
- Where the law requires it, actively exploited vulnerabilities and severe incidents are reported to the competent authority and to ENISA within the legal deadlines.

Scope: the Adim Starting Point desktop program, the license server at `license.adim.cc`, and the website `asp.adim.cc`. Out of scope: denial-of-service and volume attacks, social engineering of people, automated guessing of license keys.

## Support period

Free security updates are provided until **2031-12-31** for this product line (at least five years from the first release). The date is only ever moved later.

Only the newest released version receives fixes. The program checks once a day, at start, whether a newer version exists (switchable off in Settings); when a release fixes a security problem, the signed `latest.json` also carries a short security notice, which the program shows. Updates are signed; the program never installs anything by itself.

## Verifying a download

See `release/VERIFY.md`. Installers and the SBOM are listed in a signed `SHA256SUMS` file.

## Components (SBOM)

Each release has a CycloneDX software bill of materials, `adim-starting-point-<version>.cdx.json`, next to the installers (see `SBOM.md`).

## Release security routine

Before every release the maintainer (1) checks that the Electron version is still one of the three newest major versions and the newest patch release of its major, (2) runs `npm audit` for what the program ships and for the build tools and decides on every high or critical finding, (3) checks that the support end date is still in the future, (4) runs all automated tests, and (5) writes the date and the result in the release log. `release/security-check.mjs` does steps 1 to 3. A release is not made when step 1 or a finding in step 2 for shipped code fails.

## Not audited

The program has not been independently audited. Do not read the absence of a published advisory as a promise that none exists.
