/**
 * What the app's iframe asks the content origin with, and so does the origin's own
 * wrapper page's iframe (TASK-1084): `Sec-Fetch-Dest: iframe`. A browser sets it
 * itself, and a page's script cannot; a test has to say it. Without it the origin
 * answers an HTML view with its wrapper page, not the page.
 */
export const AS_FRAME: RequestInit = { headers: { 'sec-fetch-dest': 'iframe' } };
