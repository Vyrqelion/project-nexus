import type { SqlRow, SqlValue } from '../driver';
import type { SearchFilters, SearchResult } from '../types';
import { mapItemRow, type RepositoryContext } from './base';

/**
 * Sanitizes an arbitrary user search string into a safe FTS5 MATCH expression.
 *
 * - Strips all FTS5 syntax metacharacters (`"`, `-`, `*`, `:`, `(`, `)`, `^`, `'`, `/`, `\`, etc.)
 *   by splitting on non-alphanumeric Unicode characters.
 * - Wraps each token in double quotes so FTS5 reserved keywords (`AND`, `OR`, `NOT`, `NEAR`)
 *   are treated as literal search terms rather than operators.
 * - Appends `*` to each token for instant type-ahead prefix matching.
 * - Returns `null` if no searchable tokens remain.
 */
export function sanitizeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    return null;
  }

  return tokens
    .map((token) => `"${token.replaceAll('"', '')}"*`)
    .join(' ');
}

export class SearchRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async search(rawQuery: string, filters: SearchFilters = {}): Promise<SearchResult[]> {
    const matchExpr = sanitizeFtsQuery(rawQuery);
    if (!matchExpr) {
      return [];
    }

    const joins: string[] = [];
    const conditions: string[] = [
      'items_fts MATCH ?',
      'i.deleted_at IS NULL',
    ];
    const params: SqlValue[] = [matchExpr];

    if (filters.type) {
      conditions.push('i.type = ?');
      params.push(filters.type);
    }

    if (filters.status) {
      conditions.push('i.status = ?');
      params.push(filters.status);
    }

    if (filters.contextId) {
      joins.push(
        `INNER JOIN edges e ON e.from_id = i.id AND e.to_id = ? AND e.relation_type = 'in_context' AND e.deleted_at IS NULL`,
      );
      params.push(filters.contextId);
    }

    if (filters.tag) {
      joins.push('INNER JOIN item_tags it ON it.item_id = i.id');
      joins.push('INNER JOIN tags t ON t.id = it.tag_id');
      conditions.push('t.name = ?');
      params.push(filters.tag.trim().toLowerCase());
    }

    const limit = filters.limit ?? 50;
    const offset = filters.offset ?? 0;

    // Column weights: (item_id=0.0, title=5.0, body_md=2.0, extracted_text=1.0, tags_flat=3.0)
    // In SQLite FTS5, bm25() returns negative scores where more negative = higher relevance.
    const sql = `
      SELECT
        i.*,
        bm25(items_fts, 0.0, 5.0, 2.0, 1.0, 3.0) AS rank,
        snippet(items_fts, -1, '<mark>', '</mark>', '...', 24) AS snippet,
        items_fts.tags_flat AS tags_flat
      FROM items_fts
      INNER JOIN items i ON i.id = items_fts.item_id
      ${joins.join('\n')}
      WHERE ${conditions.join(' AND ')}
      ORDER BY rank ASC, i.updated_at DESC
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    const rows = await this.ctx.driver.getAll<SqlRow>(sql, params);

    return rows.map((row) => {
      const tagsFlat = String(row.tags_flat ?? '').trim();
      const tags = tagsFlat.length > 0 ? tagsFlat.split(/\s+/).filter(Boolean) : [];
      return {
        item: mapItemRow(row),
        rank: Number(row.rank ?? 0),
        snippet: String(row.snippet ?? ''),
        tags,
      };
    });
  }
}
