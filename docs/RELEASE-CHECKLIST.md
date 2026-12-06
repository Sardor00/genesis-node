# Release checklist

## Private repository setup
- [ ] Create a private GitHub repository named `genesis-node`.
- [ ] Review and commit this source tree only, excluding local node data and credentials.
- [ ] Generate and review `package-lock.json` using the intended Node.js/npm runtime, then use `npm ci --ignore-scripts` for reproducible installation.
- [ ] Run `npm test` and `npm run check` on Node.js >=26.13.0.
- [ ] Invite one authorized external developer and verify a fresh installation and independent synchronization.

## Before public source release
- [ ] Maintainer selects a software license and confirms rights to all included code.
- [ ] Review whether the pinned VPS IP/certificate should be publicly disclosed; establish a bootstrap rotation process.
- [ ] Review endpoint resource limits, public access, abuse controls, and failure recovery.
- [ ] Clearly distinguish this read-only reader from the future full permissionless node.
- [ ] Publish reproducible release archive and checksum; document limitations and supported runtime.

## Future implementation
- [ ] Permissionless peer discovery and public node admission.
- [ ] Automated fork recovery in the distributed client.
- [ ] Independent mining and wallet interfaces.
- [ ] Scalability and independent security review.
