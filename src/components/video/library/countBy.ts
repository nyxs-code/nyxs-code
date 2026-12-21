/** How many cards each category holds. */
export const countBy = <C extends string>(categories: readonly C[], of: (id: C) => number) => Object.fromEntries(categories.map((id) => [id, of(id)])) as Record<C, number>;
