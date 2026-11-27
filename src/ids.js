'use strict';
// USB IDs. DNP and Citizen share the 0x1343 vendor for the RX1 family.
// The RX1HS is the same USB device as the RX1 — it's told apart by firmware >= 2.00.
const SUPPORTED_IDS = [{ vid: 0x1343, pid: 0x0005, family: 'DS-RX1' }];

module.exports = { SUPPORTED_IDS };
