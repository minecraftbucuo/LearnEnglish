import { createEmptyCard, fsrs, State, type CardInput } from 'ts-fsrs'
import type { Rating, ReviewState } from './types'

// 旧键盘日志的 1 和 3 无法可靠区分，不重放；仅从旧排期估计初始稳定度。
function toCard(state: ReviewState, saved: string | null, now: Date): CardInput {
  if (saved) return JSON.parse(saved) as CardInput
  const card = createEmptyCard(now)
  if (!state.lastReviewedAt || !state.reps || state.intervalDays < 1) return card
  return {
    ...card, state: State.Review, due: state.dueAt, last_review: state.lastReviewedAt,
    scheduled_days: state.intervalDays, stability: state.intervalDays,
    difficulty: 5, reps: state.reps, lapses: state.lapses
  }
}

const scheduler = fsrs({ request_retention: 0.9, maximum_interval: 3650, enable_fuzz: false,
  learning_steps: ['10m'], relearning_steps: ['10m'] })

export function schedule(state: ReviewState, saved: string | null, rating: Rating, now: Date) {
  const { card } = scheduler.next(toCard(state, saved, now), now, rating)
  return {
    fsrs: JSON.stringify(card), dueAt: card.due.toISOString(),
    intervalDays: (card.due.getTime() - now.getTime()) / 86_400_000,
    reps: state.reps + 1, lapses: state.lapses + Number(rating === 1)
  }
}

export function preview(state: ReviewState, saved: string | null, now: Date): Record<Rating, number> {
  const options = scheduler.repeat(toCard(state, saved, now), now)
  const minutes = (rating: Rating) => Math.round((options[rating].card.due.getTime() - now.getTime()) / 60_000)
  return { 1: minutes(1), 2: minutes(2), 3: minutes(3) }
}
