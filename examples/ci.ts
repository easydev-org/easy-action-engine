// Example plan — FULLY CHAINED, one step per line. This is the whole plan file a user writes.
import { plan, oci, boot, sh } from "../src/index.ts";
import deploy from "./steps/deploy.ts"; // a plugin: ONE file, no npm publish

export default plan("easy-vm")
  .guest("alpine-minimal")
    .build()
      .step(oci.pull({ ref: "ghcr.io/me/kernels:microvm-bzImage", dst: "evm/" }))
      .step(sh({ run: "python3 microvm/build.py --distro alpine --out evm/alpine.raw.zst" }))
      .step(oci.push({ src: "evm/alpine.raw.zst", ref: "ghcr.io/me/easy-vm:rootfs-alpine-disk" }))
    .smoke()
      .step(boot({ kernel: "evm/microvm-bzImage", append: "console=ttyS0 root=/dev/vda rw", assert: ["vda"] }))

  .guest("nixos-minimal")
    .build()
      .step(sh({ run: "python3 microvm/build.py --distro nixos --out evm/nixos.raw.zst" }))
      .step(oci.push({ src: "evm/nixos.raw.zst", ref: "ghcr.io/me/easy-vm:rootfs-nixos-disk" }))
    .smoke()
      .step(boot({ kernel: "evm/microvm-bzImage", append: "console=ttyS0 root=/dev/vda rw init=/sbin/init", assert: ["vda"] }))
      .step(deploy({ dir: "k8s/" }))

  .preset("linux", ["alpine-minimal", "nixos-minimal"]);
