import React from 'react';
import { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { SunsetWidget } from './SunsetWidget';
import { refreshSkyWidgetFromStorage } from '../utils/ui/widgetStorage';

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetAction, widgetInfo } = props;
  const w = widgetInfo?.width;
  const h = widgetInfo?.height;

  switch (widgetAction) {
    case 'WIDGET_ADDED':
    case 'WIDGET_UPDATE': {
      const data = await refreshSkyWidgetFromStorage(true);
      props.renderWidget(<SunsetWidget data={data} widgetWidth={w} widgetHeight={h} />);
      break;
    }
    case 'WIDGET_RESIZED': {
      const data = await refreshSkyWidgetFromStorage(false);
      props.renderWidget(<SunsetWidget data={data} widgetWidth={w} widgetHeight={h} />);
      break;
    }
    default:
      break;
  }
}
