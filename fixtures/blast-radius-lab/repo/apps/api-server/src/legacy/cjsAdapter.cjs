const helper = require("./cjsHelper.cjs")
exports.getLegacyFee = (cents) => helper.computeLegacyFee(cents)
