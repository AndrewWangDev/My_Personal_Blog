import type { APIRoute } from 'astro';
import { getBookmarkPage } from '../../../utils/bookmark-page';

export const GET: APIRoute = (context) => getBookmarkPage(context, 'resources');
