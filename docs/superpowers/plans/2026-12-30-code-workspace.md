# Coding workspace: implementation plan

**Spec:** [2026-12-30-code-workspace-design.md](../specs/2026-12-30-code-workspace-design.md)

No addresses, passwords or keys in Git. Don't touch the guests 100 to 103.

- [ ] **1. The office plugin.** `proxmox/code/files/office.js` with its tests.
- [ ] **2. The gate.** `proxmox/code/files/gate.mjs` with its tests: model requests and office events only.
- [ ] **3. The container.** `proxmox/code/setup.sh` and the files it puts in place: `opencode.json`, systemd units, firewall rules.
- [ ] **4. The address.** `kubernetes/apps/code/`: only Service, Ingress and README, in the style of `ai`. The homepage card.
- [ ] **5. The notes.** `proxmox/code/README.md`, the guest list in `proxmox/README.md`, the main README, the office's README.
- [ ] **6. Review**, then push the branch. I merge.
- [ ] **7. By hand, me:** an Open WebUI key from a normal account, `setup.sh` on megatron, the DHCP reservation, the EndpointSlice, the context size in the `ai` container.
- [ ] **8. Try it.** The local agent writes one small real tool. Run its tests by hand and report what it did, including what failed.
