import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { BEARER_PREFIX } from '../auth.constants';
import { JwtPayload } from '../auth.types';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user: unknown }>();
    const payload = await this.verifyBearer(request.headers?.authorization);

    if (payload) request.user = payload;
    // Public routes accept anonymous callers, but still identify a valid token.
    else if (!isPublic) throw new UnauthorizedException();

    return true;
  }

  private async verifyBearer(header?: string): Promise<JwtPayload | null> {
    if (!header?.startsWith(BEARER_PREFIX)) return null;

    try {
      return await this.jwtService.verifyAsync<JwtPayload>(
        header.slice(BEARER_PREFIX.length),
      );
    } catch {
      return null;
    }
  }
}
