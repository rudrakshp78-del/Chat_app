const router = require("express").Router();

const authRoute = require("./auth");
const userRoute = require("./user");
const statusRoute = require("./status");
const featuresRoute = require("./features");

router.use("/auth", authRoute);
router.use("/user", userRoute);
router.use("/status", statusRoute);
router.use("/features", featuresRoute);

module.exports = router;