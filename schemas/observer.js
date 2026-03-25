'use strict';
const { z } = require('zod');
const ObserverSchema = z.object({
  lat:   z.number().min(-90).max(90),
  lon:   z.number().min(-180).max(180),
  alt_m: z.number().min(0).default(0),
  name:  z.string().optional(),
});
module.exports = { ObserverSchema };
