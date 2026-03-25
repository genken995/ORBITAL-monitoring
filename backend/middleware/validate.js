'use strict';
/**
 * Zod-based request body validation middleware factory.
 * Usage: router.post('/route', validate(MyZodSchema), handler)
 */
const { z } = require('zod');

function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        error: 'Validation error',
        details: result.error.errors.map(e => ({ path: e.path.join('.'), message: e.message })),
      });
    }
    req.body = result.data;
    next();
  };
}

module.exports = { validate };
