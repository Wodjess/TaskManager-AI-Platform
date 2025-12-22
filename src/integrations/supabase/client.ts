import type { Database } from './types';

type Filter = { column: string; op: 'eq' | 'in'; value: any };

type SelectOptions = {
  count?: 'exact';
  head?: boolean;
};

type OrderOptions = {
  ascending?: boolean;
};

type DbResponse<T> = {
  data: T;
  error: string | null;
  count?: number | null;
};

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

const fetchJson = async <T>(path: string, body: any): Promise<DbResponse<T>> => {
  const response = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  const payload = data && typeof data === 'object' ? data : {};
  const errorMessage =
    payload.error || payload.detail || (response.status === 401 ? 'Unauthorized' : 'Request failed');
  if (!response.ok) {
    return { data: (payload.data ?? null) as T, error: errorMessage, count: payload.count ?? null };
  }
  return {
    data: (payload.data ?? null) as T,
    error: payload.error ?? null,
    count: payload.count ?? null,
  };
};

class QueryBuilder<T = any> implements PromiseLike<DbResponse<T>> {
  private table: string;
  private filters: Filter[] = [];
  private orderBy?: { column: string; ascending: boolean };
  private limitValue?: number;
  private offsetValue?: number;
  private operation: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private columns: string | undefined;
  private values: any;
  private returning: string | undefined;
  private singleMode?: 'single' | 'maybe';
  private selectOptions: SelectOptions = {};

  constructor(table: string) {
    this.table = table;
  }

  eq(column: string, value: any) {
    this.filters.push({ column, op: 'eq', value });
    return this;
  }

  in(column: string, value: any[]) {
    this.filters.push({ column, op: 'in', value });
    return this;
  }

  order(column: string, options?: OrderOptions) {
    this.orderBy = { column, ascending: options?.ascending ?? true };
    return this;
  }

  limit(count: number) {
    this.limitValue = count;
    return this;
  }

  range(from: number, to: number) {
    this.offsetValue = from;
    this.limitValue = to - from + 1;
    return this;
  }

  select(columns: string = '*', options: SelectOptions = {}) {
    if (this.operation === 'insert' || this.operation === 'update' || this.operation === 'delete') {
      this.returning = columns;
    } else {
      this.operation = 'select';
      this.columns = columns;
      this.selectOptions = options;
    }
    return this;
  }

  maybeSingle() {
    this.singleMode = 'maybe';
    return this.execute() as Promise<DbResponse<T>>;
  }

  single() {
    this.singleMode = 'single';
    return this.execute() as Promise<DbResponse<T>>;
  }

  insert(values: any) {
    this.operation = 'insert';
    this.values = values;
    return this;
  }

  update(values: any) {
    this.operation = 'update';
    this.values = values;
    return this;
  }

  delete() {
    this.operation = 'delete';
    return this;
  }

  async execute(): Promise<DbResponse<T>> {
    if (this.operation === 'select') {
      return fetchJson('/db/select', {
        table: this.table,
        columns: this.columns,
        filters: this.filters,
        order_by: this.orderBy?.column,
        ascending: this.orderBy?.ascending ?? true,
        limit: this.limitValue,
        offset: this.offsetValue,
        count: this.selectOptions.count,
        head: this.selectOptions.head ?? false,
        single: this.singleMode,
      });
    }
    if (this.operation === 'insert') {
      return fetchJson('/db/insert', {
        table: this.table,
        values: this.values,
        returning: this.returning ?? '*',
      });
    }
    if (this.operation === 'update') {
      return fetchJson('/db/update', {
        table: this.table,
        values: this.values,
        filters: this.filters,
        returning: this.returning ?? '*',
      });
    }
    return fetchJson('/db/delete', {
      table: this.table,
      filters: this.filters,
      returning: this.returning,
    });
  }

  then<TResult1 = DbResponse<T>, TResult2 = never>(
    onfulfilled?: ((value: DbResponse<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

type Channel = {
  on: () => Channel;
  subscribe: () => Channel;
};

const createChannel = (): Channel => ({
  on: () => createChannel(),
  subscribe: () => createChannel(),
});

export const supabase = {
  from: <T = Database>(table: string) => new QueryBuilder<T>(table),
  rpc: (fn: string, params: Record<string, any>) => fetchJson('/db/rpc', { function: fn, params }),
  channel: (_name: string) => createChannel(),
  removeChannel: (_channel: Channel) => undefined,
};
