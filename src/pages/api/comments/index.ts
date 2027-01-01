import type { APIRoute } from 'astro';
import { jsonObject } from '../../../utils/json-object';
import { env } from "cloudflare:workers";

interface CommentRow {
  id: number;
  content: string;
  created_at: string | null;
  parent_id: number | null;
  username: string | null;
  is_deleted: number | null;
  is_own: number | null;
  like_count: number;
  has_liked: number;
}

interface CommentNode extends Pick<CommentRow, 'id' | 'content' | 'created_at' | 'parent_id' | 'like_count'> {
  username: string;
  is_deleted: boolean;
  is_own: boolean;
  has_liked: boolean;
  replies: CommentNode[];
}

export const GET: APIRoute = async ({ request, locals }) => {
  const url = new URL(request.url);
  const postId = url.searchParams.get('post_id');
  const currentUserId = locals.user?.id || '';

  if (!postId) {
    return new Response(JSON.stringify({ error: "post_id is required" }), { status: 400 });
  }

  try {
    const db = env.DB;
    // 获取评论列表及其用户信息和点赞信息（不暴露用户原生数据库 UUID）
    const { results } = await db.prepare(`
      SELECT c.id, c.content, c.created_at, c.parent_id, c.is_deleted, u.username,
             (c.user_id = ?) as is_own,
             (SELECT count(*) FROM interactions WHERE target_type = 'comment_like' AND target_id = c.id) as like_count,
             EXISTS(SELECT 1 FROM interactions WHERE target_type = 'comment_like' AND target_id = c.id AND user_id = ?) as has_liked
      FROM comments c
      LEFT JOIN users u ON c.user_id = u.id
      WHERE c.post_id = ?
      ORDER BY c.created_at ASC
    `).bind(currentUserId, currentUserId, postId).all<CommentRow>();

    // 组装成父子结构
    const comments: CommentNode[] = [];
    const map = new Map<number, CommentNode>();

    (results || []).forEach(row => {
      const isDeleted = !!row.is_deleted;
      const comment: CommentNode = {
        id: row.id,
        content: isDeleted ? "This comment has been deleted." : row.content,
        username: isDeleted ? "Deleted Comment" : (row.username || "Former User"),
        created_at: row.created_at,
        parent_id: row.parent_id,
        is_deleted: isDeleted,
        is_own: !!row.is_own,
        like_count: row.like_count || 0,
        has_liked: !!row.has_liked,
        replies: [] 
      };
      map.set(row.id, comment);
      if (row.parent_id) {
        const parent = map.get(row.parent_id);
        if (parent) {
          parent.replies.push(comment);
        } else {
          comments.push(comment);
        }
      } else {
        comments.push(comment);
      }
    });

    return new Response(JSON.stringify({ success: true, comments }), { status: 200 });
  } catch (error) {
    console.error("Error fetching comments:", error);
    return new Response(JSON.stringify({ error: "系统繁忙，请稍后再试" }), { status: 500 });
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.user?.id) {
    return new Response(JSON.stringify({ error: "请先登录" }), { status: 401 });
  }
  const userId = locals.user.id;

  try {
    const { postId, content, parentId } = jsonObject(await request.json());

    if (typeof postId !== 'string' || !/^(guestbook|(blog|news|res)_[a-zA-Z0-9_-]{1,64})$/.test(postId)) {
      return new Response(JSON.stringify({ error: "无效的目标帖子 ID" }), { status: 400 });
    }

    if (!content || typeof content !== 'string' || !content.trim()) {
      return new Response(JSON.stringify({ error: "评论内容不能为空" }), { status: 400 });
    }

    const trimmedContent = content.trim();
    if (trimmedContent.length > 2000) {
      return new Response(JSON.stringify({ error: "评论内容长度不能超过 2000 个字符" }), { status: 400 });
    }

    const db = env.DB;

    let normalizedParentId: number | null = null;
    if (parentId !== undefined && parentId !== null && parentId !== '') {
      const parsedParent = Number(parentId);
      if (!Number.isInteger(parsedParent) || parsedParent <= 0) {
        return new Response(JSON.stringify({ error: "无效的回复目标" }), { status: 400 });
      }
      const parentComment = await db.prepare(
        'SELECT id FROM comments WHERE id = ? AND post_id = ?'
      ).bind(parsedParent, postId).first();
      if (!parentComment) {
        return new Response(JSON.stringify({ error: "回复的目标评论不存在" }), { status: 400 });
      }
      normalizedParentId = parsedParent;
    }

    await db.prepare(`
      INSERT INTO comments (post_id, user_id, parent_id, content) 
      VALUES (?, ?, ?, ?)
    `).bind(postId, userId, normalizedParentId, trimmedContent).run();

    return new Response(JSON.stringify({ success: true, message: "评论成功" }), { status: 200 });
  } catch (error) {
    console.error("Error posting comment:", error);
    return new Response(JSON.stringify({ error: "系统繁忙，请稍后再试" }), { status: 500 });
  }
};
