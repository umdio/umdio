// api.umd.io: the Sinatra app's v0 and v1 routes on Workers and Turso.
//
// The routes and filters are registered in the order server.rb registered the
// Ruby modules, because Sinatra uses the first route that matches.

import { App, Env } from './app.ts';
import { registerBus } from './bus.ts';
import { registerCourses } from './courses.ts';
import { registerMajors, registerMap, registerRoot } from './misc.ts';
import { registerProfessors } from './professors.ts';
import { startScrapes } from './scrape.ts';

const app = new App();
registerProfessors(app);
registerCourses(app);
registerBus(app);
registerMap(app);
registerMajors(app);
registerRoot(app);

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return app.fetch(req, env);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(startScrapes(controller.cron, env));
  },
} satisfies ExportedHandler<Env>;
