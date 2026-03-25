'use strict';
const { z } = require('zod');
const NoradSchema = z.object({
  norad: z.string().regex(/^\d{1,9}$/, 'NORAD ID must be 1-9 digits'),
});
module.exports = { NoradSchema };
