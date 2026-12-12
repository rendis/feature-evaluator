# Funcionalidades y decisiones de producto

La [guía de la consola](../UI-FLOW.md) explica cómo utilizar cada módulo. Las [comprobaciones técnicas](implementation-plan.md) relacionan estas decisiones con el código y las pruebas.

## Comportamiento vigente

| Funcionalidad | Qué se puede hacer |
| --- | --- |
| [Despliegue gradual](../flows/rollout-flow.md) | Limitar una regla a un porcentaje de los usuarios identificados que cumplen su condición. Al subir del 10 % al 50 %, el grupo inicial sigue incluido si se mantienen la clave de la función, la semilla y los identificadores. |
| [Cambios programados](../flows/schedules-flow.md) | Activar o desactivar una función, cambiar su valor predeterminado o modificar sus entornos en una fecha futura. Se puede cancelar un cambio pendiente. |
| [Historial](../flows/history-flow.md) | Consultar cambios por entidad, acción, autor y fecha. Los eventos con diferencias muestran los valores anteriores y nuevos. |
| [Espacios de trabajo](../flows/workspaces-flow.md) | Separar productos, datos y permisos. Una misma clave de función puede existir en varios espacios. Se puede archivar un espacio con datos y restaurarlo después. |
| [Experimentos](../flows/experiments-flow.md) | Comparar dos o más variantes, registrar exposiciones y conversiones y elegir un ganador al completar el experimento. |

### Archivar y restaurar

Archivar es reversible. Conserva la configuración y los datos del espacio y bloquea las evaluaciones hasta que se restaura. La operación `DELETE` de espacios también archiva por compatibilidad. Antes de archivar, cancela los cambios programados que quieras evitar durante ese período.

### Cantidad de variantes

Se pueden configurar más de cuatro variantes. Cada una necesita una clave única, un valor del tipo de la función y un peso entero entre 0 y 100. Los pesos deben sumar 100. Por ejemplo, cinco variantes con un 20 % cada una son válidas. Una variante con peso cero no recibe tráfico, por lo que hasta 100 variantes pueden recibir tráfico a la vez.

## Mejora futura

**Programar cambios de porcentaje de una regla.** Hoy se puede editar el porcentaje manualmente. La mejora permitiría guardar de antemano una secuencia como el 10 % hoy, el 50 % el lunes y el 100 % el viernes. Cada paso debería poder cancelarse mientras esté pendiente y quedar registrado al ejecutarse. Es una mejora opcional que no bloquea el despliegue actual.
