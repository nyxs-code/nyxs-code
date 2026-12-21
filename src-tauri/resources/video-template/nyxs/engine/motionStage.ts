import { isRendering } from "./media";
import { SmearBudget } from "./motionLook";

const budget = new SmearBudget();

/** The most folds a trail may have at a frame of the composition: all in a render or paused, fewer when the
 *  player can't keep up. */
export const mostFolds = (frame: number): number => (isRendering() ? 5 : budget.folds(frame, performance.now()));
