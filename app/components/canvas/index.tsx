'use client';

import { createGradientImage } from '@/app/graph';
import { DEFAULT_CANVAS_SETTINGS } from '@/app/graph/constants';
import { cn } from '@/app/lib/utils';
import {
  CANVAS_BACKGROUND_CLASS_NAME,
  SHADER_BACKGROUND_CLASS_NAME,
  SHADER_CONTAINER_CLASS_NAME,
} from './constants';
import type { AuroraShadersProps, CanvasBackgroundProps, GradientMeshShadersProps } from './types';
import {
  getAuroraFallbackBackground,
  getGradientMeshFallbackBackground,
  getPatternStyle,
} from './utils';

export const CanvasBackground = ({ gradient, pattern, preset, shader }: CanvasBackgroundProps) => {
  if (preset === 'none') return null;

  if (preset === 'gradient') {
    const style = { backgroundImage: createGradientImage(gradient) };
    return <div className={CANVAS_BACKGROUND_CLASS_NAME} style={style} />;
  }

  if (preset === 'aurora') {
    return (
      <div className={CANVAS_BACKGROUND_CLASS_NAME}>
        <AuroraBackground className={SHADER_BACKGROUND_CLASS_NAME} {...shader.aurora} />
      </div>
    );
  }

  if (preset === 'gradient-mesh') {
    return (
      <div className={CANVAS_BACKGROUND_CLASS_NAME}>
        <GradientMeshBackground className={SHADER_BACKGROUND_CLASS_NAME} {...shader.gradientMesh} />
      </div>
    );
  }

  const style = getPatternStyle(preset, pattern);
  return <div className={CANVAS_BACKGROUND_CLASS_NAME} style={style} />;
};

const AuroraBackground = ({
  className,
  colorA = DEFAULT_CANVAS_SETTINGS.shader.aurora.colorA,
  colorB = DEFAULT_CANVAS_SETTINGS.shader.aurora.colorB,
  colorC = DEFAULT_CANVAS_SETTINGS.shader.aurora.colorC,
  style,
  ...props
}: AuroraShadersProps) => {
  const fallbackBackground = getAuroraFallbackBackground(colorA, colorB, colorC);
  const backgroundStyle = Object.assign({}, { backgroundImage: fallbackBackground }, style);
  const containerClassName = cn(SHADER_CONTAINER_CLASS_NAME, className);
  return <div className={containerClassName} style={backgroundStyle} {...props} />;
};

const GradientMeshBackground = ({
  className,
  colorA = DEFAULT_CANVAS_SETTINGS.shader.gradientMesh.colorA,
  colorB = DEFAULT_CANVAS_SETTINGS.shader.gradientMesh.colorB,
  style,
  ...props
}: GradientMeshShadersProps) => {
  const fallbackBackground = getGradientMeshFallbackBackground(colorA, colorB);
  const backgroundStyle = Object.assign({}, { backgroundImage: fallbackBackground }, style);
  const containerClassName = cn(SHADER_CONTAINER_CLASS_NAME, className);
  return <div className={containerClassName} style={backgroundStyle} {...props} />;
};
