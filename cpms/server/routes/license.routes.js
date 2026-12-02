module.exports = app => {
    const licenseController = require("../controllers/license.controller");
    const checkAuth  = require('../middleware/auth.middleware')

    var router = require("express").Router();
    router.post("/", checkAuth, licenseController.create);
    router.get("/:id", checkAuth, licenseController.findDetail);
    router.put("/:id/reset-imei", checkAuth, licenseController.resetImei);
    // Delete a User with id
    router.delete("/:id", checkAuth, licenseController.delete);
    app.use("/api/license", router);
  };
  