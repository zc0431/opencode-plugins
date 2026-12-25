import plugin = require("@opencode/plugin")
import { setup } from "./app"

module.exports = plugin.defineWindow(setup)
