// Not a spec to run. It makes `tsc -p spec` check the `paths` mapping for
// Bombadil's resources extra, which has no `exports` entry in its package
// and so is only reachable through that mapping. Delete once a real spec
// imports it.
export { noResourceLeak } from "@antithesishq/bombadil/browser/extras/resources";
