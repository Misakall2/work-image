export * from "./core.js";
export * from "./devices.js";
export * from "./patrol.js";
export * from "./tasks.js";
export * from "./releases-schedules.js";

import * as core from "./core.js";
import * as devices from "./devices.js";
import * as patrol from "./patrol.js";
import * as releasesSchedules from "./releases-schedules.js";
import * as tasks from "./tasks.js";

export const schema = {
  ...core,
  ...devices,
  ...patrol,
  ...tasks,
  ...releasesSchedules,
};
