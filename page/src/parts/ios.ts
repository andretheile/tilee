/** Whether this is an iPhone or iPad. An iPad says that it is a Mac, and is one that is touched. */
export const onIos = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
