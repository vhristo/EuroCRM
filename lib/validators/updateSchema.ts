import { z } from 'zod'

type UpdateShape<Shape extends z.ZodRawShape> = {
  [Key in keyof Shape]: z.ZodOptional<
    Shape[Key] extends z.ZodDefault<infer Inner> ? Inner : Shape[Key]
  >
}

/**
 * Derives the schema for a partial update from a create schema: every field
 * becomes optional and loses its default.
 *
 * Use this instead of `.partial()`. Zod 4 still applies a field's default when
 * the field is optional, so with `.partial()` an update that only sends `phone`
 * would also reset `currency` and empty `tags`.
 */
export function toUpdateSchema<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>
): z.ZodObject<UpdateShape<Shape>> {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      z.optional(field instanceof z.ZodDefault ? field.unwrap() : field),
    ])
  )
  return z.object(shape as UpdateShape<Shape>)
}
