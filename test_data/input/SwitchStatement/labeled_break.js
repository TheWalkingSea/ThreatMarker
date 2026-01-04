var x = 1;
var y = 3;
var result = 0;

outer: switch (x) {
    case 1:
        switch (y) {
            case 3:
                result = 11;
                break outer;
            case 2:
                result = 12;
                break;
            default:
                result = 10;
        }
        result = 100;
    case 2:
        result = 20;
        break;
    default:
        result = 0;
}

result;