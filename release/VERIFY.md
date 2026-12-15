# Verify a download

Each release folder contains the installers, `SHA256SUMS` and `SHA256SUMS.sig`. The release public key is `release-key.pub` in this folder and at https://asp.adim.cc/release-key.pub. The two copies must be identical.

```
sha256sum -c --ignore-missing SHA256SUMS
openssl pkeyutl -verify -pubin -inkey release-key.pub -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
```

Expected: `OK` next to your installer, and `Signature Verified Successfully`. The signature is Ed25519 over the exact bytes of `SHA256SUMS`. The private key is kept offline by the seller and never on a server.
