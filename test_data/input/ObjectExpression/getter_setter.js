var _value = 0;

var obj = {
    get value() {
        return _value;
    },
    set value(v) {
        _value = v;
    },
    get computed() {
        return _value * 2;
    }
};

var result1 = obj.value;
obj.value = 10;
var result2 = obj.value;
var result3 = obj.computed;

result1;
result2;
result3;
_value;
