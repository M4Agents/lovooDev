import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, X } from 'lucide-react'

interface DisconnectedInstance {
  instanceId?: string
  instanceName: string
  oldStatus: string
  newStatus: string
}

export const InstanceDisconnectedNotification: React.FC = () => {
  const { t } = useTranslation('chat')
  const [notifications, setNotifications] = useState<DisconnectedInstance[]>([])

  useEffect(() => {
    const handleInstanceDisconnected = (event: CustomEvent) => {
      const { instanceName, oldStatus, newStatus, instanceId } = event.detail || {}
      if (typeof instanceName !== 'string' || typeof newStatus !== 'string') return
      setNotifications(prev => {
        const duplicate = prev.some((item) => (
          item.newStatus === newStatus
          && ((instanceId && item.instanceId === instanceId) || item.instanceName === instanceName)
        ))
        if (duplicate) return prev
        return [...prev, { instanceId, instanceName, oldStatus, newStatus }]
      })
      
      setTimeout(() => {
        setNotifications(prev => prev.filter((item) => !(
          item.newStatus === newStatus
          && ((instanceId && item.instanceId === instanceId) || item.instanceName === instanceName)
        )))
      }, 5000)
    }

    const handleInstanceReconnected = (event: CustomEvent) => {
      const { instanceName, instanceId } = event.detail || {}
      setNotifications(prev => prev.filter((item) => {
        if (instanceId && item.instanceId === instanceId) return false
        if (instanceName && item.instanceName === instanceName) return false
        return true
      }))
    }

    window.addEventListener('whatsapp-instance-disconnected', handleInstanceDisconnected as EventListener)
    window.addEventListener('whatsapp-instance-reconnected', handleInstanceReconnected as EventListener)

    return () => {
      window.removeEventListener('whatsapp-instance-disconnected', handleInstanceDisconnected as EventListener)
      window.removeEventListener('whatsapp-instance-reconnected', handleInstanceReconnected as EventListener)
    }
  }, [])

  if (notifications.length === 0) return null

  return (
    <div className="fixed top-4 right-4 z-50 space-y-2">
      {notifications.map((notification, index) => (
        <div
          key={`${notification.instanceId || notification.instanceName}-${index}`}
          className="bg-red-50 border-l-4 border-red-400 p-4 rounded-lg shadow-lg max-w-md animate-slide-in"
        >
          <div className="flex items-start">
            <AlertCircle className="h-5 w-5 text-red-400 mt-0.5" />
            <div className="ml-3 flex-1">
              <h3 className="text-sm font-medium text-red-800">
                {t('notifications.disconnectedTitle')}
              </h3>
              <p className="mt-1 text-sm text-red-700">
                {t('notifications.disconnectedBody', { name: notification.instanceName })}
              </p>
              <p className="mt-1 text-xs text-red-600">
                {t('notifications.reconnectHint')}
              </p>
            </div>
            <button
              onClick={() => setNotifications(prev => prev.filter((_, i) => i !== index))}
              className="ml-3 text-red-400 hover:text-red-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
