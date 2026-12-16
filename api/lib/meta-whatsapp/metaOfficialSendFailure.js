// Tradução dos códigos de envio e entrega da WhatsApp Cloud API.
// Fonte: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
// Consultada em 16/12/2026. Sem banco, rede ou React.
// O texto é um resumo em português. Não repete o payload da Meta.

const MAX_FAILURE_CODE = 2147483647;

const GENERIC = Object.freeze({
  code: null,
  category: 'unknown',
  title: 'Falha no envio',
  description: 'A Meta não concluiu o envio desta mensagem.',
  action: 'Tente novamente mais tarde. Se o problema continuar, informe o código ao suporte.',
});

const FAILURES = [
  entry(0, 'auth', 'Falha de autenticação',
    'A Meta não autenticou o acesso usado por esta conexão.',
    'Reconecte o WhatsApp oficial nas configurações da empresa.'),
  entry(1, 'availability', 'Falha temporária da Meta',
    'A Meta não conseguiu processar este envio agora.',
    'Consulte o status da plataforma da Meta e tente novamente.'),
  entry(2, 'availability', 'Meta temporariamente indisponível',
    'O serviço da Meta está instável ou sobrecarregado.',
    'Aguarde alguns minutos e tente novamente.'),
  entry(3, 'auth', 'Permissão insuficiente',
    'O acesso desta conexão não tem permissão para concluir o envio.',
    'Revise as permissões da conexão do WhatsApp oficial.'),
  entry(4, 'throughput', 'Limite de consultas atingido',
    'O aplicativo fez chamadas demais à Meta em pouco tempo.',
    'Aguarde e reduza a quantidade de envios seguidos.'),
  entry(10, 'auth', 'Permissão removida',
    'A permissão necessária para este envio não está mais disponível.',
    'Revise a conexão e a elegibilidade da conta no Gerenciador da Meta.'),
  entry(33, 'account', 'Número comercial removido',
    'O número usado neste envio não existe mais na conta.',
    'Confira se a conexão ainda aponta para um número ativo.'),
  entry(100, 'request', 'Dados do envio inválidos',
    'A Meta recusou um ou mais dados deste envio.',
    'Revise a mensagem e tente novamente.'),
  entry(190, 'auth', 'Acesso expirado',
    'O acesso desta conexão com a Meta expirou.',
    'Reconecte o WhatsApp oficial nas configurações da empresa.'),
  entry(200, 'auth', 'Acesso não informado',
    'A Meta não recebeu um acesso válido nesta tentativa.',
    'Reconecte o WhatsApp oficial e tente novamente.'),
  entry(368, 'account', 'Conta restrita por política',
    'A conta do WhatsApp Business foi restrita ou desativada por uma política da Meta.',
    'Veja as pendências da conta no Gerenciador da Meta.'),
  entry(80007, 'throughput', 'Limite da conta atingido',
    'A conta do WhatsApp Business atingiu o limite de chamadas.',
    'Aguarde ou reduza a frequência dos envios.'),
  entry(130403, 'recipient', 'Contato bloqueado pela empresa',
    'Esta empresa bloqueou este contato no WhatsApp.',
    'Desbloqueie o contato para voltar a enviar mensagens.'),
  entry(130429, 'throughput', 'Limite de envio atingido',
    'A quantidade de mensagens enviadas atingiu o limite da Meta.',
    'Aguarde e reduza a frequência dos envios.'),
  entry(130472, 'request', 'Mensagem de experimento',
    'A Meta não enviou esta mensagem porque ela fazia parte de um experimento.',
    'Use um envio comum, fora do experimento.'),
  entry(130497, 'account', 'País não permitido',
    'Esta conta não pode enviar mensagens para o país deste contato.',
    'Confira os países permitidos para a categoria do negócio.'),
  entry(131000, 'availability', 'Falha desconhecida da Meta',
    'A Meta não informou a causa desta falha.',
    'Tente novamente. Se continuar, fale com o suporte da Meta.'),
  entry(131005, 'auth', 'Permissão insuficiente',
    'O acesso desta conexão não tem permissão para concluir o envio.',
    'Revise as permissões da conexão do WhatsApp oficial.'),
  entry(131008, 'request', 'Falta uma informação',
    'O envio chegou à Meta sem uma informação obrigatória.',
    'Revise a mensagem e tente novamente.'),
  entry(131009, 'request', 'Informação inválida',
    'Uma das informações enviadas não foi aceita pela Meta.',
    'Revise os dados da mensagem e tente novamente.'),
  entry(131016, 'availability', 'Serviço temporariamente indisponível',
    'Um serviço da Meta estava indisponível neste envio.',
    'Consulte o status da plataforma e tente novamente.'),
  entry(131021, 'recipient', 'Origem e destino iguais',
    'O número de destino é o mesmo número comercial que fez o envio.',
    'Envie para um número diferente do número da empresa.'),
  entry(131026, 'recipient', 'Mensagem não entregue',
    'A Meta não conseguiu entregar a mensagem. Isso pode ocorrer se o número não usa WhatsApp, se a pessoa não aceitou os termos do aplicativo ou se o WhatsApp está desatualizado. O código não informa qual dessas situações aconteceu.',
    'Peça à pessoa para atualizar o WhatsApp, aceitar os termos e confirmar que consegue escrever para o número comercial.'),
  entry(131031, 'account', 'Conta restrita ou dados divergentes',
    'A conta foi restrita por política ou os dados enviados não conferem com o cadastro. O código não separa essas situações.',
    'Revise a situação da conta no Gerenciador da Meta.'),
  entry(131037, 'account', 'Nome de exibição pendente',
    'O número comercial ainda não tem um nome de exibição aprovado.',
    'Aprove o nome de exibição no Gerenciador da Meta.'),
  entry(131042, 'billing', 'Problema de pagamento',
    'A Meta não conseguiu validar a forma de pagamento da sua conta do WhatsApp Business.',
    'Verifique as configurações de cobrança e pagamento no Gerenciador da Meta.'),
  entry(131045, 'account', 'Número não registrado',
    'A mensagem falhou porque o número comercial não está registrado.',
    'Conclua o registro do número e tente novamente.'),
  entry(131047, 'window', 'Janela de 24 horas encerrada',
    'Já se passaram mais de 24 horas desde a última resposta desta pessoa para este número.',
    'Envie um modelo de mensagem aprovado para retomar a conversa.'),
  entry(131048, 'throughput', 'Limite por qualidade do número',
    'Este número está limitado porque muitas mensagens anteriores foram bloqueadas ou marcadas como spam.',
    'Veja a qualidade do número no Gerenciador da Meta.'),
  entry(131049, 'marketing', 'Limite de mensagens de marketing',
    'A Meta não entregou esta mensagem de marketing agora, para manter uma experiência saudável para a pessoa.',
    'Tente em outro momento. Um novo envio não garante a entrega.'),
  entry(131050, 'marketing', 'Contato recusou marketing',
    'Esta pessoa pediu para não receber mensagens de marketing desta empresa no WhatsApp.',
    'Não reenvie mensagens de marketing para este contato.'),
  entry(131051, 'request', 'Tipo de mensagem não suportado',
    'A Meta não aceita este tipo de mensagem.',
    'Envie um tipo de mensagem aceito pelo WhatsApp.'),
  entry(131053, 'media', 'Mídia não aceita',
    'A Meta não conseguiu usar o arquivo desta mensagem. O tipo ou o formato pode não ser aceito.',
    'Confira se o arquivo é um dos formatos aceitos pelo WhatsApp e tente novamente.'),
  entry(131056, 'throughput', 'Muitas mensagens para o mesmo contato',
    'Foram enviadas mensagens demais para esta pessoa em pouco tempo.',
    'Aguarde antes de escrever novamente para este número. Outros contatos não dependem dessa espera.'),
  entry(131057, 'account', 'Conta em manutenção',
    'A conta do WhatsApp Business está em manutenção.',
    'Aguarde e tente novamente mais tarde.'),
  entry(131063, 'marketing', 'Marketing desativado nesta conta',
    'Modelos de marketing estão desativados na Cloud API desta conta.',
    'Reative os modelos de marketing na conta ou use outro tipo de mensagem.'),
  entry(131064, 'throughput', 'Limite por classificação do modelo',
    'A conta atingiu um limite porque a classificação de modelos foi considerada incorreta.',
    'Revise a categoria dos modelos. A restrição é retirada pela Meta ao fim do período.'),
  entry(132000, 'template', 'Parâmetros incompletos',
    'A quantidade de informações preenchidas não corresponde ao modelo.',
    'Preencha todas as variáveis exigidas pelo modelo.'),
  entry(132001, 'template', 'Modelo indisponível',
    'Esse modelo não existe neste idioma ou ainda não foi aprovado pela Meta.',
    'Confira o nome, o idioma e se o modelo está aprovado no Gerenciador da Meta.'),
  entry(132005, 'template', 'Tradução longa demais',
    'O texto traduzido do modelo passou do tamanho aceito.',
    'Revise a tradução do modelo no Gerenciador da Meta.'),
  entry(132007, 'template', 'Modelo viola uma política',
    'O conteúdo do modelo não foi aceito pelas políticas do WhatsApp.',
    'Ajuste o conteúdo e envie o modelo para uma nova revisão.'),
  entry(132012, 'template', 'Parâmetros em formato inválido',
    'Os valores preenchidos não seguem o formato definido no modelo.',
    'Ajuste os valores ao formato do modelo e tente novamente.'),
  entry(132015, 'template', 'Modelo pausado',
    'O modelo foi pausado por baixa qualidade e não pode ser enviado.',
    'Edite o modelo para melhorar a qualidade e aguarde a nova aprovação.'),
  entry(132016, 'template', 'Modelo desativado',
    'O modelo foi pausado vezes demais e foi desativado.',
    'Crie um novo modelo com outro conteúdo.'),
  entry(132068, 'template', 'Fluxo bloqueado',
    'O fluxo do WhatsApp usado nesta mensagem está bloqueado.',
    'Corrija o fluxo no Gerenciador da Meta.'),
  entry(132069, 'template', 'Fluxo temporariamente limitado',
    'Este fluxo já foi enviado várias vezes na última hora.',
    'Aguarde para enviar este fluxo novamente.'),
  entry(133004, 'availability', 'Servidor indisponível',
    'O servidor da Meta estava temporariamente indisponível.',
    'Consulte o status da plataforma e tente novamente.'),
  entry(133010, 'account', 'Número não registrado',
    'O número comercial não está registrado na plataforma do WhatsApp.',
    'Conclua o registro do número antes de enviar.'),
  entry(134011, 'billing', 'Termos de pagamento pendentes',
    'A conta ainda não aceitou os termos de pagamento do WhatsApp.',
    'Aceite os termos de pagamento no Gerenciador da Meta e tente novamente.'),
  entry(135000, 'request', 'Falha nos dados enviados',
    'A Meta não conseguiu processar os dados desta mensagem.',
    'Revise a mensagem. Se o erro continuar, fale com o suporte.'),
];

const BY_CODE = new Map(FAILURES.map((item) => [item.code, item]));

function entry(code, category, title, description, action) {
  return Object.freeze({ code, category, title, description, action });
}

export function listMetaSendFailures() {
  return FAILURES.slice();
}

export function isMetaSendFailureCode(value) {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= MAX_FAILURE_CODE;
}

export function publicFailureCode(status, value) {
  if (status !== 'failed') return null;
  if (!isMetaSendFailureCode(value)) return null;
  return value;
}

export function describeMetaSendFailure(code) {
  if (!isMetaSendFailureCode(code)) return { ...GENERIC };
  const known = BY_CODE.get(code);
  if (!known) return { ...GENERIC, code };
  return known;
}
