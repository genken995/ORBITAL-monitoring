'use strict';
const { z } = require('zod');
const CredentialsSchema = z.object({
  spacetrack: z.object({
    user: z.string().email().optional(),
    pass: z.string().min(1).optional(),
  }).optional(),
});
module.exports = { CredentialsSchema };
