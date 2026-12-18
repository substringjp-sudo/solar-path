import React from 'react';
import { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { SunsetWidget } from './SunsetWidget';
import { refreshSkyWidgetFromStorage } from '../utils/ui/widgetStorage';

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetAction } = props;

  switch (widgetAction) {
    case 'WIDGET_ADDED':
    case 'WIDGET_UPDATE': {
      const data = await refreshSkyWidgetFromStorage(true);
      props.renderWidget(<SunsetWidget data={data} />);
      break;
    }
    case 'WIDGET_RESIZED': {
      const data = await refreshSkyWidgetFromStorage(false);
      props.renderWidget(<SunsetWidget data={data} />);
      break;
    }
    default:
      break;
  }
}
