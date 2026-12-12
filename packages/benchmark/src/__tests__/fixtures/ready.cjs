// One short-lived connection per announcement. Group lifetime is measured
// separately by inheriting the same live socket descriptor in held-group.cjs.
const { connect } = require("node:net");
function announce(record) {
  const { PROOF_PORT, PROOF_TAG } = process.env;
  const peer = connect(Number(PROOF_PORT), "127.0.0.1", () => peer.end(PROOF_TAG + " " + record + "\n"));
}
if (require.main === module) announce(process.cwd());
module.exports = announce;
