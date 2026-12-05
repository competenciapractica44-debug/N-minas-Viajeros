import React from 'react';
import { RefreshCw, Sparkles, X } from 'lucide-react';

interface PWAUpdateBannerProps {
  visible: boolean;
  isUpdating: boolean;
  hasUnsavedChanges?: boolean;
  onUpdateNow: () => void;
  onDismiss: () => void;
}

export const PWAUpdateBanner: React.FC<PWAUpdateBannerProps> = ({
  visible,
  isUpdating,
  hasUnsavedChanges = false,
  onUpdateNow,
  onDismiss,
}) => {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-gradient-to-r from-blue-700 via-blue-800 to-indigo-800 text-white border-b border-blue-900/40 shadow-sm"
    >
      <div className="max-w-5xl mx-auto px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
        <div className="flex items-start sm:items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-white/15 border border-white/20 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
            <Sparkles className="w-4 h-4 text-amber-300" />
          </div>
          <div className="space-y-0.5">
            <p className="font-bold text-white leading-snug">
              ¡Nueva versión de RutaNómina disponible!
            </p>
            <p className="text-[11px] text-blue-100 leading-snug">
              Hay mejoras listas para aplicar. Tus turnos, nóminas y datos guardados se mantendrán intactos.
              {hasUnsavedChanges && (
                <span className="text-amber-200 font-semibold">
                  {' '}
                  (Tienes cambios sin subir a Drive; seguirán guardados en este dispositivo).
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <button
            type="button"
            onClick={onUpdateNow}
            disabled={isUpdating}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs shadow-xs transition-colors cursor-pointer disabled:opacity-70"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isUpdating ? 'animate-spin' : ''}`} />
            <span>{isUpdating ? 'Actualizando...' : 'Actualizar ahora'}</span>
          </button>

          <button
            type="button"
            onClick={onDismiss}
            disabled={isUpdating}
            title="Ocultar aviso por ahora"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-blue-50 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-3.5 h-3.5 sm:hidden" />
            <span>Más tarde</span>
          </button>
        </div>
      </div>
    </div>
  );
};
