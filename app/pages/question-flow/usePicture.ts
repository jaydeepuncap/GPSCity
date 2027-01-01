import { useEffect, useRef, useState } from "react";
import type { AnswerPicture } from "../../../engine/questions/flow";
import { apiGet, pickPictureId, toast } from "../../lib/api";

/** A small copy of a picture, for the lists of answers. */
export const smallPicture = (url: string) => `${url}${url.includes("?") ? "&" : "?"}width=80`;

/**
 * Choosing an answer's picture in Shopify's Files. `onPicked` is called with
 * the page as it is when the picture arrives, not as it was at the click.
 * `onBusy`: the page holds Done and Save draft until the picture is in.
 */
export function usePicture<T>(onPicked: (target: T, picture: AnswerPicture) => void, onBusy: (busy: boolean) => void) {
  const latest = useRef(onPicked);
  latest.current = onPicked;
  // Closed meanwhile (Esc, Discard): the picture must not bring back this pop-up's old copy of the questions.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [picking, setPicking] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const choose = async (key: string, target: T, current?: string) => {
    if (picking) return;
    setPicking(key);
    onBusy(true);
    setError(null);
    try {
      const id = await pickPictureId(current);
      if (!id) return;
      const { picture } = await apiGet<{ picture: AnswerPicture }>(`/question-flow/picture?id=${encodeURIComponent(id)}`);
      if (mounted.current) latest.current(target, picture);
      else toast("The picture wasn't added, because the question was closed first.", true);
    } catch (e) {
      if (!mounted.current) toast((e as Error).message, true);
      setError({ key, message: (e as Error).message });
    } finally {
      setPicking(null);
      onBusy(false);
    }
  };
  return { picking, error, choose };
}
