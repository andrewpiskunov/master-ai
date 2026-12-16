import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TrackRow } from "./TrackRow.js";
import { Button, IconButton, SearchField, Segments, Slider, Switch, Tabs } from "./Controls.js";
import { Modal } from "./Modal.js";
import { Menu, Popover } from "./Popover.js";
import { Select } from "./Select.js";

it("переключает сегменты, вкладки и тумблер с клавиатуры", async () => {
  function Example() {
    const [value, onChange] = useState<"a" | "b">("a");
    const [checked, toggle] = useState(false);
    const props = { label: "Сцена", value, onChange, options: { a: "Лес", b: "Море" } };
    return <><Segments {...props} /><Tabs {...props} /><Switch label="Звук" checked={checked} onChange={toggle} /></>;
  }
  render(<Example />);
  await userEvent.tab();
  await userEvent.keyboard("{ArrowLeft}");
  expect(screen.getByRole("button", { pressed: true, name: "Море" })).toHaveFocus();
  await userEvent.tab();
  await userEvent.keyboard("{Home}");
  expect(screen.getByRole("tab", { selected: true, name: "Лес" })).toHaveFocus();
  await userEvent.tab();
  await userEvent.keyboard(" ");
  expect(screen.getByRole("switch")).toBeChecked();
});

it("закрывает вложенные элементы по очереди и возвращает фокус", async () => {
  const change = vi.fn();
  function Example() {
    const [open, setOpen] = useState(false);
    return <>
      <Button onClick={() => setOpen(true)}>Настройки</Button>
      {open && <Modal title="Проверка" onClose={() => setOpen(false)} footer={<Button>Готово</Button>}>
        <Popover label="Фильтры"><Select value="a" ariaLabel="Тип" onChange={change}
          options={[{ value: "a", label: "Все" }, { value: "b", label: "Бой", disabled: true }, { value: "c", label: "Дорога" }]} /></Popover>
      </Modal>}
    </>;
  }
  render(<Example />);
  const trigger = screen.getByText("Настройки");
  await userEvent.click(trigger);
  expect(screen.getByRole("dialog")).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(screen.getByText("Готово")).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByLabelText("Закрыть")).toHaveFocus();
  await userEvent.click(screen.getByLabelText("Фильтры", { selector: "button" }));
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(change).toHaveBeenCalledWith("c");
  await userEvent.keyboard("{Enter}{Escape}");
  expect(screen.getByLabelText("Тип")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(screen.getByLabelText("Фильтры")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});

it("в окне с формой переводит фокус на первое доступное поле", () => {
  render(<Modal title="Карточка" onClose={vi.fn()}>
    <input hidden /><input disabled /><Button>Идеи</Button>
    <textarea aria-label="Описание" /><input aria-label="Подпись" />
  </Modal>);
  expect(screen.getByLabelText("Описание")).toHaveFocus();
});

it("меню пропускает недоступные действия и закрывается при выборе и нажатии снаружи", async () => {
  const run = vi.fn();
  render(<><Menu label="Ещё" items={[{ label: "Удалить", onClick: run, disabled: true }, { label: "Копия", onClick: run }]} />
    <IconButton label="Домой">⌂</IconButton></>);
  await userEvent.click(screen.getByLabelText("Ещё"));
  expect(screen.getByText("Копия")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(run).toHaveBeenCalledOnce();
  await userEvent.keyboard("{Enter}");
  await userEvent.click(screen.getByLabelText("Домой"));
  expect(screen.queryByRole("menu")).toBeNull();
});

it("из окна с автофокусом возвращается к кнопке открывшего его меню", async () => {
  function Example() {
    const [open, setOpen] = useState(false);
    return <>
      <Menu label="Действия" items={[{ label: "Править", onClick: () => setOpen(true) }]} />
      {open && <Modal title="Правка" onClose={() => setOpen(false)}><input autoFocus /></Modal>}
    </>;
  }
  render(<Example />);
  const trigger = screen.getByRole("button", { name: "Действия" });
  await userEvent.click(trigger);
  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("textbox")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});

it("не открывает пустой список, в длинном списке находит вариант по началу названия", async () => {
  const change = vi.fn();
  const { rerender } = render(<Select ariaLabel="Язык" value="" options={[]} onChange={change} />);
  const trigger = screen.getByRole("button", { name: "Язык" });
  expect(trigger).toBeDisabled();
  rerender(<Select ariaLabel="Язык" value="0" onChange={change} options={[
    ...Array.from({ length: 100 }, (_, i) => ({ value: String(i), label: "Язык " + i })),
    { label: "Русский", value: "ru" },
  ]} />);
  await userEvent.click(trigger);
  await userEvent.keyboard("рус{Enter}");
  expect(change).toHaveBeenCalledWith("ru");
  expect(trigger).toHaveFocus();
});

it("поле поиска передаёт подсказку и нажатие Enter, после очистки возвращает фокус", async () => {
  const keys = vi.fn();
  function Search() {
    const [value, onChange] = useState("Лес");
    return <><SearchField autoFocus label="Сцена" value={value} onChange={onChange} aria-describedby="hint"
      onKeyDown={(e) => keys(e.key)} /><small id="hint">Уточнить</small></>;
  }
  render(<Search />);
  const field = screen.getByRole("searchbox");
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription("Уточнить");
  await userEvent.keyboard("{Enter}");
  expect(keys).toHaveBeenCalledWith("Enter");
  await userEvent.click(screen.getByLabelText("Очистить поиск"));
  expect(field).toHaveFocus();
  expect(field).toHaveValue("");
});

it("строка трека разделяет прослушивание и выбор с клавиатуры", async () => {
  const play = vi.fn(), choose = vi.fn();
  const props = { title: "Тишина", onPlay: play, onChoose: choose, actions: null };
  const view = render(<TrackRow {...props} />);
  await userEvent.tab();
  expect(screen.getByLabelText("Слушать Тишина")).toHaveFocus();
  await userEvent.keyboard(" ");
  expect(play).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
  view.rerender(<TrackRow {...props} playing />);
  expect(screen.getByLabelText("Пауза · Тишина")).toHaveFocus();
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  expect(choose).toHaveBeenCalledOnce();
});

it("не позволяет перемотку до загрузки и передаёт позицию числом", () => {
  const change = vi.fn();
  const { rerender } = render(<Slider label="Позиция" value={0} max={0} onChange={change} />);
  const position = screen.getByRole("slider", { name: "Позиция" });
  expect(position).toBeDisabled();
  rerender(<Slider label="Позиция" value={30} max={20} onChange={change} />);
  expect(position).toHaveValue("20");
  fireEvent.change(position, { target: { value: "12.5" } });
  expect(change).toHaveBeenCalledWith(12.5);
});
