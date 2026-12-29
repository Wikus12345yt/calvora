import { Hono } from 'hono';
import {
  CreateTodoRequestSchema,
  DeleteTodoQuerySchema,
  ListTodosQuerySchema,
  TimeBlockTodoRequestSchema,
  UpdateTodoRequestSchema,
} from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import {
  createTodo,
  deleteTodo,
  listTodos,
  timeBlockTodo,
  updateTodo,
} from '../services/todo.service.js';

export function createTodoRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', (c) => {
    const account = c.get('account');
    const query = ListTodosQuerySchema.parse(c.req.query());
    const todos = listTodos(deps.db, account.id, query);
    return c.json({ todos });
  });

  app.post('/', async (c) => {
    const account = c.get('account');
    const body = await c.req.json();
    const input = CreateTodoRequestSchema.parse(body);

    const todo = await createTodo(deps.db, account, input, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json({ todo }, 201);
  });

  app.patch('/:uid', async (c) => {
    const account = c.get('account');
    const uid = decodeURIComponent(c.req.param('uid'));
    const body = await c.req.json();
    const input = UpdateTodoRequestSchema.parse(body);

    const todo = await updateTodo(deps.db, account, uid, input, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json({ todo });
  });

  app.delete('/:uid', async (c) => {
    const account = c.get('account');
    const uid = decodeURIComponent(c.req.param('uid'));
    const query = DeleteTodoQuerySchema.parse(c.req.query());

    const result = await deleteTodo(deps.db, account, uid, query, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(result);
  });

  app.post('/:uid/time-block', async (c) => {
    const account = c.get('account');
    const session = c.get('session');
    const uid = decodeURIComponent(c.req.param('uid'));
    const body = await c.req.json();
    const input = TimeBlockTodoRequestSchema.parse(body);

    const result = await timeBlockTodo(deps.db, account, uid, input, session.userTimezone, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(result, 201);
  });

  return app;
}
