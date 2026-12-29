const router = require("express").Router();
const authController = require("../controllers/auth");
const statusController = require("../controllers/status");

// All status routes require authentication
router.post("/create", authController.protect, statusController.createStatus);
router.get("/all", authController.protect, statusController.getAllStatuses);
router.get("/scheduled", authController.protect, statusController.getScheduledStatuses);
router.patch("/scheduled/:id", authController.protect, statusController.updateScheduledStatus);
router.post("/scheduled/:id/post-now", authController.protect, statusController.postScheduledStatusNow);
router.post("/view/:id", authController.protect, statusController.viewStatus);
router.delete("/:id", authController.protect, statusController.deleteStatus);

module.exports = router;
