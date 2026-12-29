import { useStore } from '../store'
import { useHandVideo } from '../video/handVideo'
import { expectHands } from './session'

const shown = (): boolean => {
  const { settings } = useStore.getState()
  return settings.handsEnabled && !(settings.handVideoEnabled && useHandVideo.getState().element)
}

/** The user has begun something that ends with new hands (a take, a conversion, an edit): the page gives notice of that. Costs nothing to call often.
 *  `sure` is asked only when it would make a difference. */
export function handsSoon(sure: () => boolean = () => true): void {
  expectHands(() => { if (!shown()) throw new Error('hands: not shown') }, sure)
}
